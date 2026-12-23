import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { config } from '../../lib/config.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { readsOf } from '../../quality/check-views/unchanged.mjs';
import { lockedSection, lockedSql, NOT_MEASURED, updateHistory } from '../../quality/history.mjs';
import { planViews, VIEWS } from '../../quality/journal-install.mjs';
import { authorCost, authorSql, costRow, projectFields } from '../../quality/project-fields.mjs';
import { repricedCostRow } from '../../quality/backfill-test-runs.mjs';
import { LATE_COLUMNS } from '../../quality/record.mjs';
import { tableSchema } from '../../quality/sqlite-schema.mjs';
import { twins } from '../../quality/sqlite-views.mjs';
import { fakeTables } from './fixtures/bigquery-tables.mjs';

const REPO = config().repo;
const VIEW = 'v_locked_tests';
const T = (day, hm) => `2026-11-${day}T${hm}:00.000Z`;
const quiet = async (fn) => {
  const write = process.stderr.write;
  const said = [];
  process.stderr.write = (s) => (said.push(String(s)), true);
  try {
    return { value: await fn(), said: said.join('') };
  } finally {
    process.stderr.write = write;
  }
};

const car = (pr, issue, o = {}) => ({ pr, car_issue: issue, train_issue: 9790, branch: `fix/${issue}-x`, opened_at: T(20, '08:00'), merged_at: T(20, '10:00'), recorded_at: T(20, '10:00'), source: 'fixture', set_bug_fix: true, ...o });
const commit = (pr, sha, o = {}) => ({ pr, head: `h${pr}`, sha, parents: 1, recorded_at: T(20, '10:00'), source: 'fixture', ...o });
const file = (pr, sha, path, [additions, deletions, parents = 1]) => commit(pr, sha, { path, status: 'modified', additions, deletions, parents });
const event = (id, stage, ts, o = {}) => ({ event_id: id, stage, ts, recorded_at: ts, source: 'fixture', ...o });
const lock = (revision, path, state, cost) => ({ car_issue: 9702, revision, path, state, commit: state === 'unanswered' ? null : `a${Math.min(revision, 2)}`, recorded_at: T(20, `0${revision}:00`), source: 'locked-test', cost_usd: cost, billing: 'subscription' });

const CASE = {
  cars: [
    car(9801, 9702, { set_locked_test: 'locked' }),
    car(9802, 9703, { set_locked_test: 'control' }),
    car(9803, 9705, { set_locked_test: 'none: a configuration change' }),
    car(9804, 9707, { set_locked_test: 'late' }),
    car(9805, 9704, { set_locked_test: 'locked', merged_at: null }),
    car(9806, 9709, { set_bug_fix: false }),
    car(9807, 9706, { set_locked_test: 'locked' }),
    car(9808, 9708, { set_locked_test: 'locked' }),
    car(9810, 9790, { branch: 'train/0.9.1', version: '0.9.1', merged_at: T(20, '12:00'), set_bug_fix: null }),
    car(9811, 9791, { branch: 'train/0.9.2', version: '0.9.2', merged_at: T(22, '12:00'), set_bug_fix: null }),
  ],
  car_commits: [
    commit(9801, 'a1'),
    file(9801, 'a1', 'ci/test/x.test.mjs', [40, 0]),
    commit(9801, 'a2'),
    file(9801, 'a2', 'ci/test/x.test.mjs', [5, 5]),
    commit(9801, 'd1'),
    file(9801, 'd1', 'lib/fix.mjs', [30, 5]),
    file(9801, 'd1', 'ci/test/y.test.mjs', [6, 2]),
    commit(9801, 'm1', { parents: 2 }),
    file(9801, 'm1', 'ci/test/z.test.mjs', [50, 50, 2]),
    commit(9802, 'd2'),
    file(9802, 'd2', 'ci/test/z.test.mjs', [3, 10]),
    commit(9803, 'd3'),
    file(9803, 'd3', 'lib/a.mjs', [1, 0]),
  ],
  car_diffs: [
    { pr: 9801, head: 'h9801', path: 'lib/fix.mjs', status: 'modified', additions: 80, deletions: 20, recorded_at: T(20, '10:00'), source: 'fixture' },
    { pr: 9802, head: 'h9802', path: 'lib/b.mjs', status: 'modified', additions: 40, deletions: 10, recorded_at: T(20, '10:00'), source: 'fixture' },
  ],
  locked_tests: [
    lock(1, 'ci/test/x.test.mjs', 'locked', '0.600'),
    lock(1, 'ci/test/x2.test.mjs', 'locked', '0.600'),
    lock(1, 'unanswered:codex:u1', 'unanswered', '0.200'),
    lock(2, 'ci/test/x.test.mjs', 'locked', '0.300'),
    lock(3, 'ci/test/x.test.mjs', 'kept', '0.300'),
    { car_issue: 9706, revision: 1, path: null, state: 'none', recorded_at: T(20, '07:00'), source: 'locked-test', billing: 'none' },
    { car_issue: 9708, revision: 1, path: null, state: 'none', reason: 'RT_TEST_ONE=none in /p/rational-trains.product.conf:9: no locked test can be run', recorded_at: T(20, '07:00'), source: 'locked-test', billing: 'none' },
  ],
  car_events: [
    event('9702:test_flagged:1:1', 'test_flagged', T(20, '09:00'), { pr: 9801, detail: 'flag 1: the fixture is wrong' }),
    event('9702:test_flagged:2:2', 'test_flagged', T(20, '09:30'), { pr: 9801, detail: 'flag 2: still wrong' }),
    event('9704:test_flagged:3:3', 'test_flagged', T(20, '09:40'), { pr: 9805, detail: 'locked test contested three times: flag 3: no' }),
    event('9805:handed_back:h9805:1', 'handed_back', T(20, '09:50'), { pr: 9805, detail: 'blocked: locked test contested three times' }),
    event('9810:live', 'live', T(20, '13:00'), { pr: 9810, detail: `app${' (production)'}` }),
  ],
  main_commits: [{ sha: 'r1', committed_at: T(21, '09:00'), subject: 'Revert "Merge pull request #9802 from omicron-soft/fix/9703-x"', recorded_at: T(21, '09:00'), source: 'fixture' }],
  review_runs: [
    { pr: 9801, head: 'h9801', reviewer: 'sonnet', round: 1, recorded_at: T(20, '09:00'), source: 'fixture' },
    { pr: 9801, head: 'h9801', reviewer: 'sonnet', round: 2, recorded_at: T(20, '09:30'), source: 'fixture' },
    { pr: 9802, head: 'h9802', reviewer: 'sonnet', round: 1, recorded_at: T(20, '09:00'), source: 'fixture' },
  ],
  findings: [
    { pr: 9801, head: 'h1', finding_id: 'S1', round: 1, kind: 'kept', verdict: 'real', finding_key: 'k1', recorded_at: T(20, '09:00'), source: 'fixture' },
    { pr: 9801, head: 'h2', finding_id: 'R2S1', round: 2, kind: 'kept', verdict: 'real', finding_key: 'k1', recorded_at: T(20, '09:30'), source: 'fixture' },
    { pr: 9801, head: 'h1', finding_id: 'C1', round: 1, kind: 'kept', verdict: 'false', recorded_at: T(20, '09:00'), source: 'fixture' },
    { pr: 9802, head: 'h1', finding_id: 'S1', round: 1, kind: 'kept', verdict: 'real', recorded_at: T(20, '09:00'), source: 'fixture' },
  ],
  car_costs: [
    { pr: 9801, recorded_at: T(20, '11:00'), source: 'fixture', api_price_usd: '5.000', test_author_cost_usd: '1.400' },
    { pr: 9802, recorded_at: T(20, '11:00'), source: 'fixture', api_price_usd: '3.000', test_author_cost_usd: '0.000' },
  ],
};
const RAILGUN = [
  { repo: REPO, car_issue: 9702, release_pr: false, go_to_ready_min: 120 },
  { repo: REPO, car_issue: 9703, release_pr: false, go_to_ready_min: 60 },
];
const COLUMNS = ['car_issue', 'arm', 'blocked', 'author_none', 'arm_off', 'test_lines_added', 'test_lines_deleted', 'flags', 'revisions', 'keeps', 'rounds', 'real_findings', 'code_lines', 'real_per_100_lines', 'in_production', 'settled', 'escaped', 'api_price_usd', 'test_author_cost_usd', 'go_to_ready_min'];
const cell = (v) => (v === 'true' || v === 'false' ? v === 'true' : v != null && /^-?\d+(\.\d+)?$/.test(String(v)) ? Number(v) : v);

// protects: the comparison made before what it reads, missing from the default activation, or a measure counted from the wrong rows (an author's or merge commit as the developer's edit, a finding twice, a release PR as a car)
test('[1743-a31cc0] v_locked_tests in both stores: one row per bug-fix car with its arm and §6\'s measures', async () => {
  assert.ok(VIEWS.includes(VIEW) && twins().some((t) => t.name === VIEW && t.file));
  const reads = readsOf(fs.readFileSync(new URL(`../../quality/views/${VIEW}.sql`, import.meta.url), 'utf8'));
  for (const used of reads) assert.ok(VIEWS.indexOf(used) < VIEWS.indexOf(VIEW), `${used} is made after ${VIEW}`);
  assert.ok(['locked_tests_latest', 'car_costs_latest', 'v_pr_size', 'v_railgun', 'railgun_lines'].every((v) => reads.includes(v)));
  const plans = await planViews({ token: 't', fetchImpl: fakeTables({}).fetchImpl, version: '0.7.43' });
  assert.deepEqual(plans.filter((p) => p.view === VIEW).map((p) => p.action), ['create'], 'the default BigQuery activation makes it');

  const db = fixtureJournal({ rows: CASE, asRows: { v_railgun: RAILGUN } });
  try {
    const got = db.query(`SELECT ${COLUMNS.join(', ')} FROM ${VIEW} ORDER BY car_issue`).map((r) => COLUMNS.map((c) => cell(r[c])));
    assert.deepEqual(got, [
      [9702, 'locked', false, false, false, 6, 2, 2, 1, 1, 2, 1, 100, 1, true, true, false, 5, 1.4, 120],
      [9703, 'control', false, false, false, 3, 10, 0, 0, 0, 1, 1, 50, 2, true, true, true, 3, 0, 60],
      [9704, 'locked', true, false, false, null, null, 1, 0, 0, null, null, null, null, false, false, false, null, null, null],
      [9705, 'none: a configuration change', false, false, false, 0, 0, 0, 0, 0, null, 0, 0, null, true, true, false, null, null, null],
      [9706, 'locked', false, true, false, null, null, 0, 0, 0, null, 0, null, null, true, true, false, null, null, null],
      [9707, 'late', false, false, false, null, null, 0, 0, 0, null, 0, null, null, true, true, false, null, null, null],
      [9708, 'locked', false, false, true, null, null, 0, 0, 0, null, 0, null, null, true, true, false, null, null, null],
    ]);
    const retried = db.query(`SELECT author_none FROM ${VIEW} WHERE car_issue = 9702`);
    assert.equal(cell(retried[0].author_none), false, 'a locked write after a none is the answer in force');
  } finally {
    db.close();
  }
});

// protects: the author's runs left out of a car's price, counted once per locked file or once per PR, an unanswered attempt's cost lost, or an unknown read as $0
test('[1743-820b52] car_costs gains test_author_cost_usd, summed into api_price_usd', async () => {
  assert.deepEqual(tableSchema('car_costs').filter((f) => f.name === 'test_author_cost_usd').map((f) => [f.type, f.mode]), [['NUMERIC', 'NULLABLE']]);
  assert.ok(LATE_COLUMNS.car_costs.includes('test_author_cost_usd'), 'a car_costs table without it takes the row without it');
  assert.equal(authorCost(CASE.locked_tests), 0.6 + 0.2 + 0.3 + 0.3);
  assert.equal(authorCost([{ revision: 1, path: null, state: 'none', cost_usd: null, billing: 'none' }]), 0, 'no author ran');
  assert.equal(authorCost([...CASE.locked_tests, { revision: 4, path: 'unanswered:claude-code:s', state: 'unanswered', cost_usd: null, billing: 'subscription' }]), null);
  assert.equal(authorCost([]), 0);
  const again = [{ revision: 1, path: null, state: 'none', author: null, commit: null, cost_usd: '1', billing: 'subscription' }, ...['a', 'b'].map((f) => ({ revision: 1, path: f, state: 'locked', author: 'codex:x', commit: 'c1', cost_usd: '2', billing: 'subscription' }))];
  assert.equal(authorCost(again), 3, 'a write retried after its none is a run of its own');
  assert.match(authorSql(9702), /FROM `\{\{project\}\}\.\{\{dataset\}\}\.locked_tests` WHERE car_issue = 9702 AND /);

  const reviews = [{ round: '1', source: 'car-report', cost_usd: '1' }];
  const row = costRow({ pr: 9801, car: { car_issue: 9702 }, reviews, session: { requests: 1, costUsd: 2, unpriced: 0, unmapped: 0, tokens: null }, author: 1.4 });
  assert.deepEqual([row.test_author_cost_usd, row.api_price_usd], ['1.400', '4.400']);
  assert.deepEqual([costRow({ pr: 9800, car: { car_issue: 9702 }, reviews, newest: false, author: 1.4 }).test_author_cost_usd], ['0.000']);
  assert.equal(costRow({ pr: 9801, car: { car_issue: 9702 }, reviews, session: { requests: 1, costUsd: 2, unpriced: 0, unmapped: 0 }, author: null }).api_price_usd, null);

  const carRow = { pr: 9801, car_issue: 9702, train_issue: null, branch: 'fix/9702-a', merge_commit: null, opened_at: T(20, '08:00') };
  const gh = (args) => (args[0] === 'pr' ? JSON.stringify({ files: [], headRefName: 'fix/9702-a', mergeCommit: null }) : JSON.stringify({ data: {} }));
  const older = { pr: 9800, car_issue: 9702, review_cost_usd: '1.000', test_cost_usd: '0.000', session_cost_usd: '0.000', session_requests: 0, test_author_cost_usd: '1.100', api_price_usd: '2.100' };
  const run = (authorImpl, mine = null) =>
    quiet(async () => {
      const written = [];
      const queryImpl = async (sql) => (!sql.includes('car_costs_latest') ? (sql.includes('cars_latest') ? [{ pr: 9800, opened_at: T(19, '08:00') }] : []) : sql.includes('pr = 9801') ? (mine ? [mine] : []) : [older]);
      await projectFields(9801, { post: true, gh, readCarImpl: async () => ({ car: carRow, events: [], reviews, tests: [] }), queryImpl, sessionsImpl: async () => new Map(), turnsImpl: async () => [], authorImpl, recordImpl: async (t) => (written.push(...(t.car_costs ?? [])), { ok: true }), diffImpl: () => [], token: 't', startImpl: async () => null });
      return written;
    });
  const asked = [];
  const { value: priced } = await run(async (issue, o) => (asked.push([issue, o.from]), CASE.locked_tests));
  assert.deepEqual(asked, [[9702, 'write']]);
  assert.deepEqual(priced.map((r) => [r.pr, r.test_author_cost_usd]), [[9801, '1.400'], [9800, '0.000']], 'the newest PR carries the whole, an older one is rewritten to 0');
  assert.equal(priced[1].api_price_usd, '1.000');
  const { value: unmade, said } = await run(async () => {
    throw new Error('Not found: Table example-project:example_dataset.locked_tests_latest');
  });
  assert.equal(unmade[0].test_author_cost_usd, '0.000');
  assert.match(said, /test author not read \(Not found: Table [^)]*\); no locked test is journalled here yet: \$0/);
  const { value: kept } = await run(async () => {
    throw new Error('the read timed out');
  }, { pr: 9801, car_issue: 9702, test_author_cost_usd: '1.400' });
  assert.equal(kept[0].test_author_cost_usd, '1.400', 'a refresh that cannot read the rows keeps the charge');
  const { value: unknown } = await run(async () => {
    throw new Error('the read timed out');
  }, { pr: 9801, car_issue: 9702, test_author_cost_usd: null });
  assert.deepEqual([unknown[0].test_author_cost_usd, unknown[0].api_price_usd], [null, null], "an unknown charge stays unknown, never an older PR's 0");

  const stored = { pr: '9801', car_issue: '9702', review_cost_usd: '1.000', test_cost_usd: null, session_cost_usd: '2.000', test_author_cost_usd: '1.400' };
  const at = { recordedAt: T(21, '00:00') };
  assert.deepEqual(['test_author_cost_usd', 'api_price_usd'].map((c) => repricedCostRow(stored, [{ cost_usd: '0.5' }], at)[c]), ['1.400', '4.900']);
  const empty = { ...stored, test_author_cost_usd: null };
  assert.equal(repricedCostRow(empty, [{ cost_usd: '0.5' }], { ...at, authored: new Set([9702]) }).api_price_usd, null, "a locked car's unknown charge stays unknown");
  assert.deepEqual(['test_author_cost_usd', 'api_price_usd'].map((c) => repricedCostRow(empty, [{ cost_usd: '0.5' }], at)[c]), ['0.000', '3.500']);
  const { test_author_cost_usd: _gone, ...before } = stored;
  const old = repricedCostRow(before, [{ cost_usd: '0.5' }], at);
  assert.deepEqual([Object.hasOwn(old, 'test_author_cost_usd'), old.api_price_usd], [false, '3.500']);
  const inside = repricedCostRow({ ...before, test_cost_usd: '0.200', api_price_usd: '4.600' }, [{ cost_usd: '0.5' }], { ...at, authored: new Set([9702]) });
  assert.deepEqual([Object.hasOwn(inside, 'test_author_cost_usd'), inside.api_price_usd], [false, '4.900'], 'a table without the column keeps the charge its total holds');
  assert.equal(repricedCostRow(before, [{ cost_usd: '0.5' }], { ...at, authored: new Set([9702]) }).api_price_usd, null, 'and with no total to move, a locked car is unknown');
});

const ROW = (arm, o = {}) => ({ arm, opened_at: T(20, '08:00'), settled: false, blocked: false, escaped: false, flags: 0, revisions: 0, keeps: 0, ...o });

// protects: the arms read without their counts of the cars outside them, a trial read before its bars, or the section lost from the history
test('[1743-4977ea] the Quality history shows the two arms side by side with their counts of settled, none:, late and blocked cars, and the bars of §6', async () => {
  const rows = [
    ROW('locked', { settled: true, escaped: false, test_lines_added: 10, test_lines_deleted: 2, flags: 2, revisions: 1, keeps: 1, rounds: 2, real_findings: 1, code_lines: 100, api_price_usd: 6, test_author_cost_usd: 1.5, go_to_ready_min: 120 }),
    ROW('locked', { blocked: true, flags: 3 }),
    ROW('control', { settled: 1, escaped: 1, test_lines_added: 4, test_lines_deleted: 8, rounds: 1, real_findings: 2, code_lines: 50, api_price_usd: 3, test_author_cost_usd: 0, go_to_ready_min: 60 }),
    ROW('none: a configuration change'),
    ROW('late'),
    ROW(null),
    ROW('locked', { author_none: true, settled: true }),
  ];
  const section = lockedSection(rows, { now: T(28, '12:00') });
  assert.match(section, /^## Locked tests, the A\/B\n/);
  assert.match(section, /Out of the comparison, read first: 1 `none:`, 1 `late`, 1 with no arm read, 1 `locked` with no test \(the author's `none`\), not measured with the locked arm off: RT_TEST_ONE unset or none\. Read it at 30 settled cars in each arm \(locked 1, control 1\) or 2027-01-15, eight weeks after the first car, whichever comes first\./);
  assert.deepEqual(section.split('\n').filter((l) => l.startsWith('|')), [
    '| measure | locked (even) | control (odd) |',
    '|---|---|---|',
    '| bug-fix cars | 2 | 1 |',
    '| settled cars | 1 | 1 |',
    '| blocked cars | 1 | 0 |',
    "| the developer's test lines a car, added / deleted | 10.0 (1 of 2) / 2.0 (1 of 2) | 4.0 / 8.0 |",
    '| flags / revisions / keeps | 5 / 1 / 1 | 0 / 0 / 0 |',
    '| review rounds a car | 2.0 (1 of 2) | 1.0 |',
    '| verified real findings per 100 code lines | 1.0 | 4.0 |',
    '| escapes, of the settled cars | 0 of 1 | 1 of 1 |',
    "| cost a car, at API prices (the author's runs in it) | $6.00 (1 of 2) | $3.00 |",
    "| the test author's runs a car | $1.50 (1 of 2) | $0.00 |",
    '| GO → Ready, median | 2.0 h | 1.0 h |',
  ]);
  for (const bar of ['**A gain:** fewer escapes in `locked`', '**No gain:** neither, or a cost that grows faster', '**Either way**, the `none:`, `late` and blocked counts are read first']) assert.ok(section.includes(bar), bar);
  assert.match(lockedSection(rows, { now: '2027-01-16T00:00:00.000Z' }), /\*\*Due now:\*\* read it against the bars below/);
  assert.match(lockedSection(null), /could not be read/);
  assert.equal(lockedSection([]), '');
  assert.ok(lockedSection([ROW('locked')]).includes(`| review rounds a car | ${NOT_MEASURED} | ${NOT_MEASURED} |`));
  const streak = (/** @type {object[]} */ ...cars) => lockedSection(cars.map((o, i) => ROW('locked', { opened_at: T(20 + i, '08:00'), ...o })), { now: T(28, '12:00') });
  assert.match(streak({ arm_off: true }, {}, { arm_off: true }, { arm_off: true }), /The locked arm is empty: 2 cars in a row\*\* since 2026-11-22:/, 'a car with a test ends the run, whatever came before it');
  assert.doesNotMatch(streak({ arm_off: true }, { arm_off: true }, {}), /The locked arm is empty/, 'a newer car with a test: the arm is not empty now');
  const off = (/** @type {object} */ o) => lockedSection([ROW('locked', { arm_off: true, settled: true, ...o })], { now: T(28, '12:00') });
  assert.match(off({ none_cause: 'disabled', none_reason: 'RT_TEST_ONE=none in /home/someone/shop/rational-trains.product.conf:9: no locked test can be run' }), /\n\n\*\*The locked arm is empty: 1 car in a row\*\* since 2026-11-20: RT_TEST_ONE is none in rational-trains\.product\.conf:9\.\n/, "the file's name, never the machine's path");
  assert.match(off({ none_cause: null, none_reason: 'RT_TEST_ONE is unset: no locked test can be run' }), /RT_TEST_ONE is unset or none \(its record is from before the two were told apart\)\./);
  assert.match(off({}), /, 0 `locked` with no test \(the author's `none`\), 1 with the locked arm off: RT_TEST_ONE unset or none\. .*\n\n\| measure \|.*\n.*\n\| bug-fix cars \| 0 \| 0 \|\n/);
  const { value: r } = await quiet(() => updateHistory({ queryImpl: async (sql) => (sql === lockedSql() ? rows : []), syncImpl: async () => ({ ok: true }), on: () => true, token: 't', writes: () => 'sqlite', now: T(28, '12:00') }));
  assert.ok(r.ok && r.body.includes('## Locked tests, the A/B'), 'the refresh renders the section');
  const { value: gap, said } = await quiet(() => updateHistory({ queryImpl: async (sql) => (sql === lockedSql() ? Promise.reject(new Error(`Not found: Table p:d.${VIEW}`)) : []), syncImpl: async () => ({ ok: true }), on: () => true, token: 't', writes: () => 'sqlite' }));
  assert.ok(gap.ok && /could not be read at this refresh/.test(gap.body), 'a journal before the activation still gets its history');
  assert.match(said, /the locked tests were not read \(Not found: Table/);
});
