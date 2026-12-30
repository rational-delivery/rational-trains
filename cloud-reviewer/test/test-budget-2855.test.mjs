// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { config } from '../../lib/config.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { budgetSetting, grownFiles, readTestTime, sidesOf, testTimeOf, testTimeSection, TIMED_RELEASE, unfiledLanes } from '../../quality/suite-time.mjs';
import { renderTrainReport } from '../car-report.mjs';

const root = systemRoot();
const source = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const REPO = config().repo;
const TRAIN = 100;
const NOW = Date.parse('2026-12-20T00:00:00Z');

const run = (run_id, started_at, branch, over = {}) => ({ run_id, started_at, recorded_at: started_at, branch, repo: REPO, source: 'build', verdict: 'PASSED', from_summary: true, dirty: false, ...over });
const file = (run_id, name, seconds, over = {}) => ({ run_id, path: name, seconds, tests: 10, status: 'passed', suite: 'ci', source: 'build', repo: REPO, started_at: '2026-12-10T00:00:00Z', recorded_at: '2026-12-10T00:00:00Z', ...over });
const car = (pr, train_issue, branch, { opened_at = '2026-12-08T00:00:00Z', merged_at = null, ...over }) => ({ pr, train_issue, branch, opened_at, merged_at, car_issue: pr + 1000, version: null, state: merged_at ? 'MERGED' : 'OPEN', repo: REPO, source: 'sync', recorded_at: merged_at ?? opened_at, ...over });

const CARS = [
  car(1, 90, 'feat/1-a', { opened_at: '2026-12-08T00:00:00Z', merged_at: '2026-12-08T09:00:00Z' }),
  car(2, null, 'train/0.8.13', { opened_at: '2026-12-08T10:00:00Z', merged_at: '2026-12-08T12:00:00Z', car_issue: 90 }),
  car(3, 91, 'feat/3-other-train', { opened_at: '2026-12-08T00:00:00Z', merged_at: '2026-12-08T13:00:00Z' }),
  car(4, TRAIN, 'feat/4-b', { opened_at: '2026-12-10T00:00:00Z', merged_at: '2026-12-10T09:00:00Z' }),
  car(5, TRAIN, 'feat/5-dropped', { opened_at: '2026-12-10T01:00:00Z' }),
];
const TRAINS = [{ event_id: 'running', train_issue: TRAIN, version: '0.8.14', state: 'running', repo: REPO, source: 'test', recorded_at: '2026-12-10T00:00:00Z' }];
const BEFORE = ['b1', 'b2', 'b3'].map((id, i) => run(id, `2026-12-08T0${i + 2}:00:00Z`, 'feat/1-a', { pr: 1 }));
const AFTER = ['a1', 'a2', 'a3'].map((id, i) => run(id, `2026-12-10T0${i + 2}:00:00Z`, 'feat/4-b', { pr: 4 }));

/** Three runs a side: `old.test` 90, 100 and 110 s before, 10 s more after, where `new.test` takes 50 s. */
const files = (over = {}) => [
  ...BEFORE.map((r, i) => file(r.run_id, 'ci/test/old.test.mjs', 90 + 10 * i, over)),
  ...AFTER.flatMap((r, i) => [file(r.run_id, 'ci/test/old.test.mjs', 100 + 10 * i, over), file(r.run_id, 'ci/test/new.test.mjs', 50, over)]),
];

async function read({ rows = files(), runs = [...BEFORE, ...AFTER], cars = CARS, budget = null, unfiled = [] } = {}) {
  const db = fixtureJournal({ rows: { cars, trains: TRAINS, test_runs: runs, test_files: rows } });
  try {
    return await readTestTime({ train: TRAIN, budget, unfiled, token: 'sqlite', now: NOW, queryImpl: async (sql) => db.query(sql) });
  } finally {
    db.close();
  }
}

// protects: the figures before and after taken from the wrong runs, or with no budget beside them (integration)
test("[2855-9450c9] the train's report shows its test seconds and cases before and after, against the budget", async () => {
  const noise = [
    run('other-train', '2026-12-09T00:00:00Z', 'feat/3-other-train', { pr: 3 }),
    run('dropped', '2026-12-11T00:00:00Z', 'feat/5-dropped', { pr: 5 }),
    run('coverage', '2026-12-11T01:00:00Z', 'feat/4-b', { pr: 4, coverage_build: true }),
    run('affected', '2026-12-11T02:00:00Z', 'feat/4-b', { pr: 4, scope: 'affected' }),
    run('stopped', '2026-12-11T03:00:00Z', 'feat/4-b', { pr: 4, verdict: 'FAILED' }),
    run('dirty', '2026-12-11T04:00:00Z', 'feat/4-b', { pr: 4, dirty: true }),
  ];
  const data = await read({ runs: [...BEFORE, ...AFTER, ...noise], rows: [...files(), ...noise.map((r) => file(r.run_id, 'ci/test/old.test.mjs', 9000))], budget: 200 });
  const report = renderTrainReport([], null, { testTime: data });
  assert.match(report, /### Test time/);
  assert.match(report, /\| test seconds \| 100 s \(3 runs\) \| 160 s \(3 runs\) \| \+60 s \(\+60\.0%\) \|/);
  assert.match(report, /\| test cases \| 10 \| 20 \| \+10 \(\+100\.0%\) \|/);
  assert.match(report, /\*\*Budget:\*\* 200 s \(`RT_TEST_SECONDS_BUDGET`\), 40 s left\./);
  assert.ok(!report.includes('⚠️'));
});

// protects: a branch's own runs missed, or a figure of one run read as a median of three (integration)
test('[2855-9450c9] the branches\' own runs count, and fewer than three says so', async () => {
  const runs = [run('m', '2026-12-09T00:00:00Z', 'main'), run('t', '2026-12-11T00:00:00Z', 'train/0.8.14')];
  const data = await read({ runs, rows: [file('m', 'ci/test/old.test.mjs', 100), file('t', 'ci/test/old.test.mjs', 120)] });
  assert.match(testTimeSection(data), /\| 100 s \(1 run: fewer than 3\) \| 120 s \(1 run: fewer than 3\) \|/);
  const picked = sidesOf(TRAIN, [car(4, TRAIN, 'feat/4-b', { opened_at: '2026-12-10T00:00:00Z' }), car(9, null, 'train/0.8.14', { opened_at: '2026-12-12T00:00:00Z', car_issue: TRAIN })], [{ run_id: 'r', car_pr: '9', branch: 'train/0.8.14', started_at: '2026-12-12T00:00:00Z' }]);
  assert.deepEqual(picked.after.map((r) => r.run_id), ['r'], "the release PR's run, before its merge");
});

// protects: a warning where the owner set no budget (integration)
test('[2855-bda946] with no budget set, the report shows the growth and no warning', async () => {
  const section = testTimeSection(await read());
  assert.match(section, /\+60 s/);
  assert.match(section, /\*\*Budget:\*\* none set \(`RT_TEST_SECONDS_BUDGET`\)/);
  assert.ok(!section.includes('⚠️'));
  assert.deepEqual([budgetSetting({ get: () => 'none' }), budgetSetting({ get: () => null }), budgetSetting({ get: () => '19000' })], [null, null, 19000]);
  assert.match(source('settings.defaults.conf'), /^RT_TEST_SECONDS_BUDGET=none$/m);
});

// protects: a product's train charged with the system's own files, or the system's own train with none (integration)
test("[2855-7a0f70] a product's test files are counted for its train, and the system's for the system's", async () => {
  const product = AFTER.flatMap((r) => [file(r.run_id, 'src/test/app.test.ts', 30, { suite: null, rt_version: '0.8.14' }), file(r.run_id, 'rational-trains/ci/test/old.test.mjs', 500)]);
  const one = await read({ rows: product });
  assert.deepEqual([one.after.seconds, one.after.cases, [...one.after.files.keys()]], [30, 10, ['src/test/app.test.ts']]);
  const system = await read();
  assert.deepEqual([...system.after.files.keys()].sort(), ['ci/test/new.test.mjs', 'ci/test/old.test.mjs']);
});

// protects: an overrun with no file named, or one that stops something (integration)
test('[2855-1f21fe] over the budget: the warning line with the files that added the most, read by no gate', async () => {
  const data = await read({ budget: 150 });
  const section = testTimeSection(data);
  assert.match(section, /⚠️ \*\*Over the test budget\*\* by 10 s: 160 s against 150 s/);
  assert.match(section, /\*\*Added the most:\*\* `ci\/test\/new\.test\.mjs` \+50 s \(new\), `ci\/test\/old\.test\.mjs` \+10 s\./);
  assert.ok(!section.includes('❌'));
  assert.deepEqual(grownFiles(data).map((f) => f.seconds), [50, 10]);

  const code = fs.globSync('**/*.{mjs,sh}', { cwd: root, exclude: (n) => ['node_modules', 'test', '.git', '.claude'].includes(path.basename(String(n))) });
  const readers = code.filter((f) => /suite-time\.mjs|testSecondsBudget|RT_TEST_SECONDS_BUDGET/.test(source(f))).sort();
  assert.deepEqual(readers, ['cloud-reviewer/car-report.mjs', 'lib/settings.mjs', 'quality/check-views/queries.mjs', 'quality/suite-time.mjs']);
  const refused = renderTrainReport([], null, { testTime: await testTimeOf(TRAIN, async () => Promise.reject(new Error('the journal is away'))) });
  assert.match(refused, /\*\*Not shown:\*\* the test time was not read from the journal \(the journal is away\)/);
});

// protects: runs with no seconds per file read as a train within its budget (integration)
test('[2855-c26610] a train whose runs have no per-file seconds reads "not measured", never within the budget', async () => {
  for (const [what, o] of Object.entries({ 'no file row': { rows: [] }, 'no run': { runs: [], rows: [] }, 'a journal without the train': { cars: [] } })) {
    const data = await read({ ...o, budget: 150 });
    const section = testTimeSection(data);
    assert.equal(data.after.seconds, null, what);
    assert.match(section, /\| test seconds \| not measured \([^|]*\) \| not measured \([^|]*\) \| not measured \|/, what);
    assert.match(section, /150 s \(`RT_TEST_SECONDS_BUDGET`\); the train's test time is not measured, so nothing is said against it/, what);
    assert.ok(!/ left\.|⚠️/.test(section), what);
  }
});

// protects: an unknown time summed as 0, and a measured 0 taken for an unknown (integration)
test('[2855-a7d119] a run with a file of unknown time has no reading, and a measured zero is a time', async () => {
  const partly = await read({ rows: [...files(), ...AFTER.map((r) => file(r.run_id, 'ci/test/untimed.test.mjs', null))] });
  assert.deepEqual([partly.after.found, partly.after.runs, partly.after.seconds], [3, 0, null]);
  assert.match(testTimeSection(partly), /not measured \(0 runs, 3 more with a file of unknown time: fewer than 3\)/);

  const zero = await read({ rows: [...files(), ...AFTER.map((r) => file(r.run_id, 'ci/test/quick.test.mjs', 0))] });
  assert.equal(zero.after.seconds, 160);

  const junit = (rt_version) => read({ rows: files({ suite: null, rt_version }) });
  assert.deepEqual((await Promise.all(['0.8.13', null, '0.8.14', '0.9.0', '1.0.0', '0.8.14.1'].map(junit))).map((d) => d.after.seconds), [null, null, 160, 160, 160, 160], 'an earlier release wrote an unknown JUnit time as 0');
  const vitest = await read({ rows: files({ suite: null, rt_version: '0.8.12' }), runs: [...BEFORE, ...AFTER].map((r) => ({ ...r, vitest_seconds: 60 })) });
  assert.equal(vitest.after.seconds, 160, 'Vitest rows always kept an unknown time NULL');
});

// protects: cases whose time nobody measured left out of the report unsaid (integration)
test('cases that ran with no file recorded are named beside the figure', async () => {
  const runs = [...BEFORE, ...AFTER].map((r) => ({ ...r, tests_total: 61 }));
  assert.match(testTimeSection(await read({ runs })), /41 more cases ran with no file recorded: their time is not in these seconds/);
  assert.ok(!testTimeSection(await read()).includes('no file recorded'));

  const beside = (total, suite) => read({ runs: runs.map((r) => ({ ...r, tests_total: total })), rows: [...files(), ...AFTER.flatMap((r) => suite.map((tests) => file(r.run_id, 'tests/test_app.py', 5, { suite: null, rt_version: '0.8.14', tests })))] });
  assert.equal((await beside(500, [400])).after.elsewhere, 100, "a main suite's total is its own: the lanes' cases hide none of it");
  assert.equal((await beside(15, [])).after.elsewhere, 15, 'a main suite whose every case names no file');
});

// protects: a lane whose tests take time that no figure holds, said by nothing (integration)
test('[2899-f5cf50] a lane with no per-file report is named as not measured, beside a main suite too', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lanes-2899-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lanes = [{ name: 'py', command: 'pytest', report: { format: 'junit-xml', dialect: 'pytest', path: 'out/*.xml' } }, { name: 'e2e', command: 'npm run e2e' }, { name: 'lint-md', command: 'mdlint', report: { format: 'none' } }];
  fs.writeFileSync(path.join(dir, 'lanes.json'), JSON.stringify(lanes));
  const named = (value) => unfiledLanes({ fact: (key) => (key === 'testLanes' ? value : null), root: dir });
  assert.deepEqual(['lanes.json', 'qa=test:qa', null, 'gone.json'].map(named), [['e2e', 'lint-md'], ['qa'], [], null]);
  assert.equal(unfiledLanes({ fact: () => { throw new Error('the product file is broken'); }, root: dir }), null);

  const runs = [...BEFORE, ...AFTER].map((r) => ({ ...r, tests_total: 10, vitest_seconds: 30 }));
  const rows = AFTER.map((r) => file(r.run_id, 'src/test/app.test.ts', 30, { suite: null, rt_version: '0.8.14' }));
  const section = (unfiled) => read({ runs, rows, unfiled }).then(testTimeSection);
  const said = await section(named('lanes.json'));
  assert.match(said, /\*\*Lanes with no per-file report:\*\* `e2e`, `lint-md`: their time is not measured, so it is not in these seconds\./);
  assert.ok(!said.includes('no file recorded'), "the main suite's total holds none of the lanes' cases");
  assert.match(await section(null), /`RT_TEST_LANES` could not be read/);
  assert.ok(!/per-file report/.test(await section([])));
});

// protects: a week with no measured run read as 0, or an unknown time summed into a week (integration)
test('[2855-d08ac7] the weekly query gives the week\'s test seconds, and "not measured" for a week with no run', () => {
  const text = source('report/queries.sql').split(/\n(?=-- \d+\. )/).find((q) => q.startsWith('-- 32. ')) ?? '';
  assert.ok(text.includes(`r'${TIMED_RELEASE}'`), 'the query and the report read one rule');
  // SQLite's own week and quantile: BigQuery's have no twin here.
  const sql = text
    .replace("FORMAT_DATE('%G-W%V', DATE(started_at, '{{time_zone}}'))", "strftime('%G-W%V', started_at, 'unixepoch')")
    .replace(/APPROX_QUANTILES\(([\w.]+), 2\)\[OFFSET\(1\)\]/g, 'approx_quantile($1, 2, 1)')
    .replaceAll('{{journal_repo}}', REPO)
    .replace(/;\s*$/, '');
  const untimed = run('untimed', '2026-12-16T00:00:00Z', 'feat/4-b');
  const coverage = run('coverage', '2026-12-01T00:00:00Z', 'main', { coverage_build: true });
  const db = fixtureJournal({
    rows: {
      test_runs: [...AFTER, untimed, coverage],
      test_files: [...files(), ...AFTER.map((r) => file(r.run_id, 'rational-trains/ci/test/x.test.mjs', 500)), file('untimed', 'ci/test/old.test.mjs', 10), file('untimed', 'ci/test/junit.test.mjs', 0, { suite: null, rt_version: '0.8.13' }), file('coverage', 'ci/test/old.test.mjs', 999)],
    },
  });
  try {
    const rows = db.query(sql).map((r) => Object.values(r).map((v) => (v === null || Number.isNaN(Number(v)) ? v : Number(v))));
    assert.deepEqual(rows, [
      ['2026-W49', 'not measured', null, null, null],
      ['2026-W50', 'measured', 3, 160, 20],
      ['2026-W51', 'not measured', null, null, null],
    ]);
  } finally {
    db.close();
  }
  for (const copy of ['skills', '.claude/skills']) assert.match(source(`${copy}/train-weekly-report/SKILL.md`), /the test time \(query 32, #2855\)[^\n]*"not measured"/);
});
