// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { runRow, staticRows } from '../../quality/testRuns.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { carTable } from '../../train/ops/core/cars.mjs';
import { telemetryView } from '../../train/ops/core/telemetry.mjs';
import { carFacts } from '../../train/status/car-facts.mjs';
import { failedGatesOf, summaryLines, writeReport } from '../report.mjs';
import { brief, formatBaseline, logLines, NO_BASELINES, NOT_MEASURED, verdict, withoutPlaces } from '../static/ratchet.mjs';

const RATCHET = fileURLToPath(new URL('../static/ratchet.mjs', import.meta.url));
const NO_TOOL = `no tool: ${NO_BASELINES}`;
const made = [];
const scratch = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2601-'));
  made.push(dir);
  return dir;
};
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

/** A stage as it left its results: each tool's mode, and its result (none: the stage left nothing for it). */
function staged(tools) {
  const [reportDir, baselineDir] = [scratch(), scratch()];
  fs.mkdirSync(path.join(reportDir, 'static'));
  for (const [tool, { mode = 'enforce', result = null }] of Object.entries(tools)) {
    fs.writeFileSync(path.join(baselineDir, `${tool}.json`), formatBaseline({ tool, mode, note: null, rules: { complexity: 1 }, reportOnly: {} }));
    if (result) fs.writeFileSync(path.join(reportDir, 'static', `${tool}.json`), JSON.stringify({ tool, seconds: 1, ...result }));
  }
  return verdict({ reportDir, baselineDir, changed: null, release: false, missing: 'warn', gates: null });
}
const ran = (count) => ({ result: { status: 'ok', rules: { complexity: { count, places: [] } } } });
const absent = { result: { status: 'not applicable', reason: 'the app does not install it' } };

const noTool = (reportDir = scratch()) => verdict({ reportDir, baselineDir: [], noBaselines: true });
const GREEN = { LINT_STATUS: '0', FORMAT_STATUS: '0', TYPECHECK_STATUS: '0', REVIEWER_STATUS: '0', CI_STATUS: '0', SERVICES_STATUS: '0', VITEST_STATUS: '0', RUN_SECONDS: '100', RUN_DIR: '2026-12-22T10-00-00Z_x_abc1234_0a1b2c', SUITE_COMMAND: 'test', SUITE_REPORT: 'none' };
/** A run's written summary.json: its suite's output, no static tool listed. */
function written(output, env = {}) {
  const dir = scratch();
  for (const name of ['lint', 'typecheck', 'reviewer', 'ci', 'services']) fs.writeFileSync(path.join(dir, `${name}.txt`), '');
  fs.writeFileSync(path.join(dir, 'vitest.txt'), output);
  writeReport(dir, { ...GREEN, ...env }, { baselineDir: [], changed: null, release: false, typingContext: null });
  const read = (name) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
  return { summary: read('summary.json'), html: fs.readFileSync(path.join(dir, 'report.html'), 'utf8'), status: fs.readFileSync(path.join(dir, 'status'), 'utf8').trim() };
}

// protects: [2601-ff111d] a product that lists no static tool read as a passed static stage
test('[2601-ff111d] a stage with no tool listed is NOT MEASURED and says why', () => {
  const v = noTool();
  assert.equal(v.verdict, NOT_MEASURED);
  assert.deepEqual(logLines(v), [`== static analysis: NOT MEASURED: ${NO_TOOL}`]);
});

// protects: [2601-4c96b1] a stage of switched-off, absent or broken tools read as a pass, or one real result lost among them
test('[2601-4c96b1] no tool ran ok is NOT MEASURED, one that did is PASSED, a failing one FAILED', () => {
  const said = (tools) => logLines(staged(tools))[0].replace('== static analysis: ', '');
  assert.equal(said({ eslint: { mode: 'off' }, knip: { mode: 'off' } }), 'NOT MEASURED: every tool is off');
  assert.equal(said({ eslint: absent, knip: absent }), 'NOT MEASURED: 2 not applicable');
  assert.match(said({ eslint: {}, knip: {} }), /^NOT MEASURED: 2 did not run/);
  assert.match(said({ eslint: { mode: 'off' }, knip: absent, osv: {} }), /^NOT MEASURED: /);
  assert.equal(staged({ eslint: ran(1), knip: absent, osv: { mode: 'off' } }).verdict, 'PASSED');
  assert.equal(staged({ eslint: ran(2), knip: absent }).verdict, 'FAILED');
});

// protects: [2601-0c3aa8] a car held, or a build failed, because its product measures nothing
test('[2601-0c3aa8] NOT MEASURED fails no gate, the ratchet exits 0, and a passed run says it on its head line', () => {
  const lane = { status: 0 };
  const run = { suite: { ran: false }, vitestStatus: null, wroteReport: false, lint: { status: 0, errors: 0 }, format: { status: 0, present: true }, typecheck: { status: 0 }, typing: { failed: false }, reviewer: lane, ci: lane, productLanes: [], gates: null };
  const gatesOf = (staticAnalysis) => failedGatesOf({ ...run, staticAnalysis }).filter((gate) => gate === 'static');
  assert.deepEqual([gatesOf(noTool()), gatesOf(staged({ eslint: ran(2) }))], [[], ['static']]);

  const ratchet = (missing) => spawnSync(process.execPath, [RATCHET, '--report', scratch()], { cwd: systemRoot(), encoding: 'utf8', env: { ...process.env, STATIC_CONTEXT: '', RT_GATES: '', RT_STATIC_BASELINES: 'none', RT_STATIC_MISSING: missing } });
  const quiet = ratchet('warn');
  assert.equal(quiet.status, 0, `${quiet.stdout}${quiet.stderr}`);
  assert.match(quiet.stdout, /^== static analysis: NOT MEASURED: /m);
  assert.equal(ratchet('fail').status, 1, 'a tool that must run and did not still fails it');

  const { summary, html, status } = written('');
  assert.deepEqual([summary.verdict, summary.staticAnalysis.verdict, status], ['PASSED', NOT_MEASURED, '0']);
  assert.match(summaryLines(summary)[0], /; static analysis NOT MEASURED \(no tool\b.*\); 100s$/);
  assert.ok(summaryLines({ ...summary, staticAnalysis: brief(noTool()) })[0].endsWith(`; static analysis NOT MEASURED (${NO_TOOL}); 100s`));
  assert.match(html, /<div class="tile warn"><div class="v">not measured: no tool\b[^<]*<\/div><div class="l">static analysis<\/div>/);
});

// protects: [2601-57484f] an uncounted suite recorded as 0 tests, in summary.json or in the journal
test('[2601-57484f] a suite nobody counted has null counts, said unknown on the head line and NULL in the journal', () => {
  const { summary, html } = written('ok, all good\n');
  assert.deepEqual(summary.tests, { total: null, passed: null, failed: null, skipped: null, counted: false });
  assert.match(summaryLines(summary)[0], /== PASSED: tests: count unknown \(RT_TEST_REPORT=none\): `test` exited 0; /);
  assert.doesNotMatch(`${summaryLines(summary).join('\n')}${html}`, /null|tests 0\/0/);
  const counts = (s) => { const r = runRow(s, { exitCode: 0 }); return [r.tests_total, r.tests_passed, r.tests_failed, r.tests_skipped]; };
  assert.deepEqual(counts(summary), [null, null, null, null]);
  assert.deepEqual(counts({ ...summary, vitest: { ...summary.vitest, wroteReport: true }, tests: { total: 0, passed: 0, failed: 0, skipped: 0, counted: false } }), [null, null, null, null], 'the word counted: false alone is enough');

  const crashed = written('', { SUITE_COMMAND: '', SUITE_REPORT: '', VITEST_STATUS: '1' });
  assert.equal(crashed.summary.tests.counted, false);
  assert.match(summaryLines(crashed.summary)[0], /== FAILED: tests: count unknown \(no vitest-json report was read\); /);
  assert.match(crashed.html, /<div class="tile warn"><div class="v">count unknown<\/div><div class="l">tests<\/div>/);
  assert.doesNotMatch(crashed.html, /null \/ null/);
});

// protects: [2601-65ea9e] a counted suite losing its figures to the new word
test('[2601-65ea9e] a suite counted from its node --test summary keeps its counts', () => {
  const { summary } = written('ℹ tests 8\nℹ pass 7\nℹ fail 0\nℹ cancelled 0\nℹ skipped 1\nℹ todo 0\n');
  assert.deepEqual(summary.tests, { total: 8, passed: 7, failed: 0, skipped: 1, from: 'suite' });
  assert.match(summaryLines(summary)[0], /tests: 7\/8 passed, 0 failed, from its node --test summary/);
  assert.doesNotMatch(summaryLines(summary).join('\n'), /count unknown/);
  assert.equal(runRow(summary, { exitCode: 0 }).tests_total, 8);
});

// protects: [2601-8ab10e] a run whose static stage measured nothing leaving no row, read as never run
test('[2601-8ab10e] staticRows leaves one stage row for a run with no tool row, none beside a tool row', () => {
  const rows = staticRows(JSON.parse(JSON.stringify(withoutPlaces(noTool()))), { runId: GREEN.RUN_DIR, commit: 'abc1234', branch: 'main' });
  assert.deepEqual(rows.map((r) => [r.kind, r.tool, r.rule, r.status, r.reason, r.mode, r.count]), [['stage', '(stage)', '(stage)', 'not measured', NO_TOOL, null, null]]);
  const off = staticRows(staged({ eslint: { mode: 'off' } }), { runId: GREEN.RUN_DIR });
  assert.deepEqual(off.map((r) => [r.kind, r.status]), [['tool', 'off']]);
  assert.deepEqual(Object.keys(rows[0]).sort(), Object.keys(off[0]).sort(), 'the same columns as a tool row');
  assert.deepEqual(staticRows(undefined, { runId: GREEN.RUN_DIR }), [], 'a run with no verdict claims nothing');
});

const page = fs.readFileSync(path.join(systemRoot(), 'train/ops/index.html'), 'utf8');
/** The page's own cells of a car row. */
const testsCell = (c) => new Function('c', 'esc', page.match(/^ {4}case 'tests': (return .*;)$/m)[1])(c, String);
const effortCell = (c) => new Function('esc', `${page.match(/^const EFFORT_FROM = .*$/m)[0]}\n${page.match(/^function effortCell\(c\) \{\n[\s\S]*?^\}/m)[0]}\nreturn effortCell;`)(String)(c);

// protects: [2601-bb10a8] the Factory Center drawing an unmeasured run as an empty list, or as plain passed tests
test('[2601-bb10a8] the analysers lead with the stage row, and a passed car with no count says so', () => {
  const stageRow = { kind: 'stage', tool: '(stage)', rule: '(stage)', status: 'not measured', reason: NO_TOOL, mode: null, count: null };
  const tool = { kind: 'tool', tool: 'osv', status: 'did not run', reason: 'no network', mode: 'enforce', count: 9 };
  const view = (findings) => telemetryView({ calls: { static_analysers: { ok: true, data: { branch: 'main', run_id: 'r1', findings } } } });
  const { act, analysers } = view([tool, stageRow]);
  assert.deepEqual(act.tools.map((t) => [t.tool, t.state, t.status, t.reason]), [['(stage)', 'unmeasured', 'not measured', NO_TOOL], ['osv', 'unmeasured', 'did not run', 'no network']]);
  assert.deepEqual(analysers.rows.map((r) => [r.tool, r.status, r.reason, r.rules, r.over]), [['(stage)', 'not measured', NO_TOOL, null, null], ['osv', 'did not run', 'no network', 0, 0]]);
  assert.deepEqual(view([stageRow]).act.tools.map((t) => t.says), ['static analysis']);

  const raw = JSON.parse(fs.readFileSync(new URL('fixtures/ops/raw.json', import.meta.url), 'utf8'));
  const train = raw.calls.status.data.status.trains.find((t) => t.cars.some((c) => c.tests?.total === 40));
  const cars = carTable(raw, train).cars;
  const drawn = (verdictOf, total) => testsCell(cars.find((c) => c.tests === verdictOf && c.tests_total === total));
  assert.equal(drawn('PASSED', null).replace(/<span class="rv-sh">.*?<\/span>|<[^>]+>/g, ''), '✓ count unknown');
  assert.match(drawn('PASSED', null), /^<span title="PASSED, tests: count unknown/);
  assert.equal(drawn('PASSED', 40), '✓');
  assert.match(drawn('FAILED', 40), /✗/);
});

const carsOf = (cars, quality = {}) => {
  const t = { train: 39, state: 'running', cars };
  return carTable({ calls: { status: { ok: true, data: { status: { trains: [t] } } }, train_quality: { 39: quality } } }, t).cars;
};

// protects: a run that waited too long and never ran drawn as a failed one
test('[2657-757c26] a car whose newest run is NOT RUN has a neutral tests cell, a failed run keeps its ✗', () => {
  const [unrun, failed] = carsOf(['NOT RUN', 'FAILED'].map((verdictOf, i) => ({ car: i + 1, state: 'review', tests: { verdict: verdictOf } }))).map(testsCell);
  assert.doesNotMatch(unrun, /✗|rvx/);
  assert.match(unrun, /^<span class="null" title="not run: it waited too long">/);
  assert.match(failed, /✗/);
});

// protects: a car whose transcript ran at two efforts shown at its set effort, as never observed
test('[2657-b90777] a transcript at two efforts names both, with or without a set effort, and is not called unobserved', async () => {
  const cars_latest = [
    { pr: 11, car_issue: 1, train_issue: 39, developer_model: 'opus-x', developer_effort_turns: 'high 40, medium 3', set_developer_effort: 'low' },
    { pr: 12, car_issue: 2, train_issue: 39, developer_model: 'opus-x', developer_effort: 'high', developer_effort_turns: 'high 9', set_developer_effort: 'low' },
    { pr: 13, car_issue: 3, train_issue: 39, set_developer_effort: 'low' },
  ];
  const facts = await carFacts({ train: 39, askAll: async (reads) => ({ journal: null, rows: reads.map(([table]) => (table === 'cars_latest' ? cars_latest : [])) }) });
  assert.deepEqual(facts.cars.map((c) => [c.developer.effort, c.developer.effort_from]), [[null, 'transcript'], ['high', 'transcript'], [null, 'set']]);
  const rows = carsOf([1, 2, 3].map((car) => ({ car, state: 'review' })), { car_facts: { ok: true, data: facts } });
  const [mixed, one, set] = rows.map(effortCell);
  assert.match(mixed, />high, medium</);
  assert.doesNotMatch(mixed, /not observed|low/);
  assert.match(one, />high</);
  assert.match(set, /not observed.*>low</);
});
