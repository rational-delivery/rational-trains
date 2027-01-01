// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountSaid, carsSaid, COMMENTED, commentsSaid } from '../../ci/test/fixtures/issue-gh.mjs';
import { rideBars, gantt, carSections, carRide, renderStatus, staleStatus, label, span, local, STATUS_MARK } from '../../quality/ride.mjs';
import { subIssues, assembleCars, updateTrainStatus, runEvents } from '../../quality/train-status.mjs';
import { nowState } from '../../quality/summary.mjs';
import { withRide, postedData } from '../car-report.mjs';

const H1 = 'b6b5a8193dd98cfac1d2cbf2af03ab5771371eb1';
const H2 = '8502b2825b3ccdaa40e4564a4aaa048e50bb8b22';
const M = '2967a34d31733acd8073d902688b76b99a635db2';
const REPO = 'https://github.com/example-owner/example-repo';
const EVENTS = [
  { event_id: '549:pr_opened', stage: 'pr_opened', ts: '2026-10-07T08:50:47.000Z' },
  { event_id: `549:review_start:sonnet:${H1}:t1`, stage: 'review_start', reviewer: 'sonnet', head: H1, ts: '2026-10-07T08:51:09.000Z', detail: 'xhigh' },
  { event_id: 'run1:tests_start', stage: 'tests_start', head: 'b6b5a819', ts: '2026-10-07T08:51:17.000Z', detail: 'tests' },
  { event_id: 'run1:tests_end', stage: 'tests_end', head: 'b6b5a819', ts: '2026-10-07T08:54:41.000Z', detail: 'PASSED' },
  { event_id: `549:review_landed:sonnet:${H1}:t1`, stage: 'review_landed', reviewer: 'sonnet', head: H1, ts: '2026-10-07T08:57:35.000Z', detail: 'PASS' },
  { event_id: `549:round_recorded:${H1}`, stage: 'round_recorded', head: H1, ts: '2026-10-07T09:09:16.000Z', detail: 'round 1' },
  { event_id: `549:fix_pushed:${H2}`, stage: 'fix_pushed', head: H2, ts: '2026-10-07T09:09:52.000Z' },
  { event_id: 'run2:tests_start', stage: 'tests_start', head: '8502b282', ts: '2026-10-07T09:10:30.000Z', detail: 'tests' },
  { event_id: 'run2:tests_end', stage: 'tests_end', head: '8502b282', ts: '2026-10-07T09:13:42.000Z', detail: 'FAILED' },
  { event_id: `549:review_start:gemini:${H2}:exec2`, stage: 'review_start', reviewer: 'gemini', head: H2, ts: '2026-10-07T09:10:06.000Z' },
  { event_id: `549:round_recorded:${H2}`, stage: 'round_recorded', head: H2, ts: '2026-10-07T09:23:08.000Z', detail: 'round 2' },
  { event_id: '549:merged', stage: 'merged', head: M, ts: '2026-10-07T09:30:06.000Z' },
  { event_id: '549:live:acme-site', stage: 'live', head: M, ts: '2026-10-07T09:30:49.000Z', detail: 'acme-site' },
  { event_id: '549:live:acme-app', stage: 'live', head: M, ts: '2026-10-07T09:32:08.000Z', detail: 'acme-app' },
  { event_id: '549:production_verified:0.1.207', stage: 'production_verified', ts: '2026-10-07T09:32:30.000Z', detail: '0.1.207' },
];
const ROUNDS = [{ head: H1 }, { head: H2 }];
const NOW = '2026-10-07T09:40:00.000Z';
// What every task line of a gantt must look like for Mermaid's parser: a
// name with no ":", "#" or ";", a known tag, and Warsaw times.
const TASK = /^ {4}[^:#;\n]+ :(done|crit|active|milestone), \d{4}-\d\d-\d\d \d\d:\d\d:\d\d, (\d{4}-\d\d-\d\d \d\d:\d\d:\d\d|1m)$/;

const structure = (chart) => {
  const lines = chart.split('\n');
  assert.equal(lines[0], '```mermaid');
  assert.equal(lines[1], 'gantt');
  assert.ok(lines.includes('    dateFormat YYYY-MM-DD HH:mm:ss'));
  assert.equal(lines.at(-1), '```');
  for (const l of lines.slice(2, -1)) {
    if (/^ {4}(title|dateFormat|axisFormat|todayMarker|section) /.test(l)) continue;
    assert.match(l, TASK, `not a gantt task line: ${l}`);
  }
};

test('the ride: spans for tests and reviews, moments for the rest', () => {
  const bars = rideBars(EVENTS, { now: NOW });
  assert.deepEqual(bars.map((b) => [b.name, b.tag ?? 'milestone']), [
    ['PR opened', 'milestone'],
    ['Sonnet PASS', 'done'],
    ['tests PASSED', 'done'],
    ['round 1', 'milestone'],
    ['fix pushed', 'milestone'],
    ['Gemini running', 'active'],
    ['tests FAILED', 'crit'],
    ['round 2', 'milestone'],
    ['merged', 'milestone'],
    ['live', 'milestone'],
    ['verified 0.1.207', 'milestone'],
  ]);
  assert.equal(bars.find((b) => b.name === 'Gemini running').end, NOW);
  // Warsaw time: 08:51:09 UTC is 10:51:09 in October.
  assert.equal(local('2026-10-07T08:51:09.000Z'), '2026-10-07 10:51:09');
});

test("a car's ride: a section per round, then the release", () => {
  const sections = carSections(EVENTS, { rounds: ROUNDS, now: NOW });
  assert.deepEqual(sections.map((s) => [s.name, s.bars.length]), [['round 1 · b6b5a81', 4], ['round 2 · 8502b28', 4], ['release', 3]]);
  const chart = carRide(EVENTS, { rounds: ROUNDS, now: NOW });
  structure(chart.slice(chart.indexOf('```mermaid')));
  assert.equal(chart.slice(chart.indexOf('```mermaid')), [
    '```mermaid',
    'gantt',
    '    dateFormat YYYY-MM-DD HH:mm:ss',
    '    axisFormat %H:%M',
    '    todayMarker off',
    '    section round 1 · b6b5a81',
    '    PR opened :milestone, 2026-10-07 10:50:47, 1m',
    '    Sonnet PASS :done, 2026-10-07 10:51:09, 2026-10-07 10:57:35',
    '    tests PASSED :done, 2026-10-07 10:51:17, 2026-10-07 10:54:41',
    '    round 1 :milestone, 2026-10-07 11:09:16, 1m',
    '    section round 2 · 8502b28',
    '    fix pushed :milestone, 2026-10-07 11:09:52, 1m',
    '    Gemini running :active, 2026-10-07 11:10:06, 2026-10-07 11:40:00',
    '    tests FAILED :crit, 2026-10-07 11:10:30, 2026-10-07 11:13:42',
    '    round 2 :milestone, 2026-10-07 11:23:08, 1m',
    '    section release',
    '    merged :milestone, 2026-10-07 11:30:06, 1m',
    '    live :milestone, 2026-10-07 11:32:08, 1m',
    '    verified 0.1.207 :milestone, 2026-10-07 11:32:30, 1m',
    '```',
  ].join('\n'));
  assert.equal(carRide([], {}), '');
  assert.equal(label('Valuables: P3 tails of #521; done'), 'Valuables P3 tails of 521 done');
  assert.equal(span(3 * 3600 + 5 * 60), '3 h 05 min');
});

test('the car report carries its ride above its hidden data', () => {
  const body = ['<!-- car-report -->', '### Car report', '', 'table', '', '<!-- car-report-data {"pr":549,"rounds":2} -->'].join('\n');
  const out = withRide(body, '**The ride**\n\n```mermaid\ngantt\n```');
  assert.ok(out.indexOf('**The ride**') < out.indexOf('<!-- car-report-data'));
  assert.deepEqual(postedData(out), { pr: 549, rounds: 2 });
  assert.equal(withRide(body, ''), body);
});

const ISSUES = [
  { number: 486, title: 'Quality data 1/6: metrics catalogue', state: 'CLOSED' },
  { number: 489, title: "Quality data 4/6: the train's live status", state: 'OPEN' },
  { number: 497, title: 'Drawer: remove the TEMPLATE section', state: 'CLOSED' },
];
// Shaped like the views' rows over BigQuery's REST API: every value a string, times in epoch seconds.
const DATA = {
  prOf: new Map([
    [486, { pr: '544', car_issue: '486', version: '0.1.204', state: 'MERGED', branch: 'feat/486-quality-test-runs', merge_commit: '58ba721f83bc96aca8b0a5d41175494a1e3d99b5', opened_at: '1791361598' }],
    [497, { pr: '537', car_issue: '497', version: '0.1.200', state: 'MERGED', branch: 'feat/497-drawer-template-crown', merge_commit: 'ac2796dde0581f96042eff540c071d1fbbb3d1ce', opened_at: '1791330363' }],
  ]),
  reviews: [
    { pr: '544', reviewer: 'sonnet', rounds: '2', kept: '4', real: '4', false_: '0', cost: '0.9' },
    { pr: '544', reviewer: 'gemini', rounds: '2', kept: '3', real: '1', false_: '2', cost: '1.5', cost_unknown: '1' },
    { pr: '537', reviewer: 'sonnet', rounds: '1', kept: '0', real: '0', false_: '0', cost: '0.3' },
  ],
  events: [
    { event_id: '537:pr_opened', stage: 'pr_opened', pr: '537', ts: '1791330363' },
    { event_id: '537:live:acme-app', stage: 'live', pr: '537', ts: '1791330704', detail: 'acme-app' },
    { event_id: '544:issue_opened:481', stage: 'issue_opened', pr: '544', ts: '1791136000', detail: '#481' },
    { event_id: '544:pr_opened', stage: 'pr_opened', pr: '544', ts: '1791361598' },
  ],
  tests: [
    { run_id: 'r2', pr: '544', branch: 'feat/486-quality-test-runs', commit: '0834b568', started_at: '1791363131', wall_seconds: '200', verdict: 'PASSED', report_url: 'https://storage.cloud.google.com/b/r2/report.html', log_url: 'https://console.cloud.google.com/cloud-build/builds;region=europe-central2/x?project=1', cost_usd: '0.2' },
    { run_id: 'r1', pr: null, branch: 'feat/486-quality-test-runs', commit: 'b090467e', started_at: '1791361622', wall_seconds: '210', verdict: 'FAILED', report_url: null, log_url: null, cost_usd: '0.25' },
  ],
};

test('the status: cars in ride order, links, totals and the train gantt', () => {
  const cars = assembleCars(ISSUES, DATA);
  assert.deepEqual(cars.map((c) => [c.issue, c.pr]), [[497, 537], [486, 544], [489, null]]);
  assert.ok(!cars[1].events.some((e) => e.stage === 'issue_opened'));
  assert.deepEqual(cars[1].tests.map((t) => t.run_id), ['r2', 'r1']);
  assert.equal(cars[1].events.filter((e) => e.stage === 'tests_start').length, 2);
  const body = renderStatus({ train: 485, repoUrl: REPO, cars, updated: NOW, now: NOW });
  assert.ok(body.startsWith(`${STATUS_MARK}\n### Train status: #485 · 2 of 3 cars merged · v0.1.200–v0.1.204`));
  assert.match(body, /\*\*Tests in the cloud:\*\* 2 runs, 1 passed \(50%\) · Cloud Build \$0\.45/);
  assert.match(body, /Sonnet 4 \/ 4 \/ 0 · Gemini 3 \/ 1 \/ 2/);
  assert.match(body, /Sonnet \$1\.20 \(subscription, at API prices\) · Gemini \$1\.50 \+ 1 unknown \(credits\) · Cloud Build \$0\.45/);
  const uncosted = renderStatus({ train: 485, repoUrl: REPO, cars: cars.map((c) => ({ ...c, tests: c.tests.map((t) => ({ ...t, cost_usd: t.run_id === 'r1' ? null : t.cost_usd })) })), updated: NOW, now: NOW });
  assert.match(uncosted, /Cloud Build \$0\.20 \+ 1 unknown/);
  const rows = body.split('\n').filter((l) => /^\| \d+ \|/.test(l));
  assert.equal(rows.length, 3);
  assert.match(rows[0], new RegExp(`\\[#497\\]\\(${REPO}/issues/497\\).*\\[#537\\]\\(${REPO}/pull/537\\) \\(\\[ac2796d\\]\\(${REPO}/commit/ac2796dde0581f96042eff540c071d1fbbb3d1ce\\)\\) \\| v0\\.1\\.200 \\| ✅ live`));
  assert.match(rows[1], /PASSED \(\[report\]\(https:\/\/storage\.cloud\.google\.com\/b\/r2\/report\.html\) · \[log\]\(https:\/\/console\.cloud\.google\.com\/cloud-build/);
  assert.match(rows[1], /\| 4 \/ 4 \/ 0 \| 3 \/ 1 \/ 2 \| 2 \| – \|$/);
  assert.match(rows[2], /\| ⏳ \| – \|/);
  const fresh = renderStatus({ train: 9, repoUrl: REPO, cars: cars.map((c) => ({ ...c, reviews: {} })), updated: NOW, now: NOW }).split('\n').filter((l) => l.startsWith('|'));
  const width = (l) => l.split('|').length;
  assert.equal(fresh[1], '|---|---|---|---|---|---|---|---|');
  assert.ok(fresh.every((l) => width(l) === width(fresh[0]) && !l.includes('||')));
  const chart = body.slice(body.indexOf('```mermaid'));
  structure(chart);
  assert.deepEqual(chart.split('\n').filter((l) => l.includes('section')), ['    section 1 · 497 Drawer remove the TEMPLATE section', '    section 2 · 486 Quality data 1/6 metrics catalogue']);
});

test('the cars are the train issue\'s sub-issues, from recorded API JSON', () => {
  const calls = [];
  const gh = (args) => {
    calls.push(args[0]);
    return carsSaid(ISSUES);
  };
  assert.deepEqual(subIssues(485, { gh }), { repoUrl: REPO, issues: ISSUES, planned: null });
  assert.deepEqual(calls, ['api']);
  assert.throws(() => subIssues(1, { gh: () => ({ data: { repository: { issue: null } } }) }), /no issue #1/);
});

// protects: [1829-66acc4] the open manual tail #1546 shown as "Next: car 23, not started" while the release ran (#1485)
test('[1829-66acc4] a sub-issue with no plan row is a manual tail: the Now line names it as one, never as the next car', () => {
  const body = ['| # | car | depends on |', '|---|---|---|', '| 1 | #497 Drawer (with #499) | — |', '| 2 | #486 Quality | #497 |'].join('\n');
  const subs = [ISSUES[0], ISSUES[2], { number: 1546, title: 'Manual tail of #485', state: 'OPEN' }];
  const gh = () => carsSaid(subs, { body });
  const { issues, planned } = subIssues(485, { gh });
  assert.deepEqual(planned, [497, 499, 486], 'an issue a row carries is planned too');
  const live = [{ event_id: 'l', stage: 'production_verified', ts: NOW }];
  const prOf = new Map([497, 486].map((n, i) => [n, { pr: 537 + i, car_issue: n, state: 'MERGED', opened_at: `2026-10-0${i + 1}T00:00:00Z` }]));
  const events = [537, 538].flatMap((pr) => live.map((e) => ({ ...e, event_id: `${pr}:l`, pr })));
  const cars = assembleCars(issues, { prOf, reviews: [], events, tests: [] }, { planned });
  assert.deepEqual(cars.map((c) => [c.issue, c.tail]), [[497, false], [486, false], [1546, true]]);
  const now = nowState(cars, { now: NOW }).text;
  assert.equal(now, "**Now:** done. All 2 cars have merged. Open: the manual tail #1546, the owner's steps, not a car.");
  assert.doesNotMatch(now, /Next: car/);
  assert.match(nowState(assembleCars(issues, { prOf, reviews: [], events, tests: [] }), { now: NOW }).text, /Next: car 3, #1546, not started/, 'with no plan read, every sub-issue is a car, as before');
});

const ghStub = ({ existing = null } = {}) => {
  const calls = [];
  const sub = () => carsSaid(ISSUES);
  const raw = (args) => {
    calls.push(args.slice(0, 3).join(' '));
    if (args[1] === 'user') return accountSaid('example-owner');
    if (args[1] === '--paginate') return existing ? commentsSaid([{ id: 77, body: existing, login: 'example-owner' }]) : '';
    return args[1] === 'comment' ? COMMENTED : '';
  };
  return { calls, sub, raw };
};
const queryImpl = async (sql) => (sql.includes('cars_latest') ? [...DATA.prOf.values()] : sql.includes('review_runs') ? DATA.reviews : sql.includes('car_events') ? DATA.events : DATA.tests);

test('posting edits the one status comment, or makes it once', async () => {
  const first = ghStub();
  assert.equal((await updateTrainStatus(485, { post: true, gh: first.sub, ghRaw: first.raw, token: 't', queryImpl, now: NOW })).ok, true);
  assert.deepEqual(first.calls.filter((c) => !c.startsWith('api user') && !c.startsWith('api --paginate') && !c.startsWith('issue list')), ['issue comment 485']);
  const again = ghStub({ existing: `${STATUS_MARK}\nold` });
  await updateTrainStatus(485, { post: true, gh: again.sub, ghRaw: again.raw, token: 't', queryImpl, now: NOW });
  assert.deepEqual(again.calls.filter((c) => !c.startsWith('api user') && !c.startsWith('api --paginate') && !c.startsWith('issue list')), ['api -X PATCH']);
});

// protects: [1810-d92ce8] a status its writer asks from the write store reading part of the train from a local copy behind it
test('[1810-d92ce8] a status asked from the write store reads the train, its journal and its scorecard from it; by default, the read store', async () => {
  const storesOf = async (from) => {
    const seen = [];
    const gh = ghStub();
    const recorded = async (sql, o) => (seen.push([sql.match(/\.(\w+)`/)?.[1], o?.from ?? 'read']), queryImpl(sql));
    assert.equal((await updateTrainStatus(485, { post: true, gh: gh.sub, ghRaw: gh.raw, token: 't', queryImpl: recorded, now: NOW, ...(from ? { from } : {}) })).ok, true);
    return seen;
  };
  const written = await storesOf('write');
  assert.ok(['cars_latest', 'car_events_latest', 'trains_latest', 'manual_steps_latest', 'v_train_scorecard'].every((v) => written.some(([read]) => read === v)), JSON.stringify(written));
  assert.deepEqual([...new Set(written.map(([, store]) => store))], ['write']);
  assert.deepEqual([...new Set((await storesOf(null)).map(([, store]) => store))], ['read']);
});

test('the fallback keeps the last good status, saying so in one line', async () => {
  const last = `${STATUS_MARK}\n### Train status: #485 · 2 of 3 cars merged\n\n| # | car |`;
  const stale = staleStatus(last, 'BigQuery unreachable', NOW);
  assert.deepEqual(stale.split('\n').slice(0, 3), [STATUS_MARK, '> ⚠️ Not refreshed at 2026-10-07 11:40:00 Warsaw: BigQuery unreachable. This is the last good status.', '### Train status: #485 · 2 of 3 cars merged']);
  assert.equal(staleStatus(stale, 'again', NOW).split('\n').filter((l) => l.startsWith('> ⚠️')).length, 1);
  const down = async () => {
    throw new Error('query: 503 backend error');
  };
  const errs = [];
  const write = process.stderr.write;
  process.stderr.write = (s) => (errs.push(String(s)), true);
  try {
    const kept = ghStub({ existing: last });
    const r = await updateTrainStatus(485, { post: true, gh: kept.sub, ghRaw: kept.raw, token: 't', queryImpl: down, now: NOW });
    assert.deepEqual([r.ok, r.error], [false, 'query: 503 backend error']);
    assert.deepEqual(kept.calls.filter((c) => c.startsWith('api -X')), ['api -X PATCH']);
    const none = ghStub();
    await updateTrainStatus(485, { post: true, gh: none.sub, ghRaw: none.raw, token: 't', queryImpl: down, now: NOW });
    assert.deepEqual(none.calls.filter((c) => c.startsWith('api -X') || c.startsWith('issue')), []);
  } finally {
    process.stderr.write = write;
  }
  assert.match(errs.join(''), /train status: not refreshed \(query: 503 backend error\); nothing else is affected/);
});

test('a run without events is drawn from its test_runs row', () => {
  const run = { run_id: 'r1', commit: 'b090467e', started_at: '1791361622', wall_seconds: '210', verdict: 'FAILED' };
  const ev = runEvents(run, new Set());
  assert.deepEqual(ev.map((e) => [e.stage, e.ts, e.detail ?? null]), [['tests_start', '2026-10-07T08:27:02.000Z', null], ['tests_end', '2026-10-07T08:30:32.000Z', 'FAILED']]);
  assert.deepEqual(runEvents(run, new Set(['r1:tests_start'])), []);
  assert.deepEqual(runEvents({ ...run, wall_seconds: null, run_seconds: null }, new Set()), []);
});

test('the close-out run counts in the cost, not in rounds', async () => {
  const { readTrain } = await import('../../quality/train-status.mjs');
  const sqls = [];
  await readTrain([{ number: 563 }], { token: 't', queryImpl: async (sql) => (sqls.push(sql), sql.includes('cars_latest') ? [{ pr: '567', car_issue: '563', opened_at: '1791380000', branch: 'feat/563-to-pay' }] : []) });
  const reviews = sqls.find((q) => q.includes('review_runs_latest'));
  assert.match(reviews, /COUNTIF\(round IS NOT NULL\) AS rounds/);
  assert.match(reviews, /SUM\(IF\(round IS NOT NULL, kept, 0\)\) AS kept/);
  assert.match(reviews, /SUM\(cost_usd\) AS cost/);
  const body = renderStatus({
    train: 565,
    repoUrl: 'https://github.com/o/r',
    updated: '2026-10-07T18:00:00Z',
    cars: [{ issue: 563, title: 'To Pay', pr: 567, version: '0.1.216', state: 'MERGED', reviews: { sonnet: { rounds: 1, kept: 4, real: 4, false: 0, cost: 0.75, costUnknown: 0 }, codex: { rounds: 0, kept: 0, real: 0, false: 0, cost: 0.53, costUnknown: 0 } }, tests: [], events: [] }],
  });
  assert.doesNotMatch(body, /Codex k\/r\/f/);
  const two = renderStatus({
    train: 565,
    repoUrl: 'https://github.com/o/r',
    updated: '2026-10-07T18:00:00Z',
    cars: [
      { issue: 1, title: 'a', pr: 11, state: 'MERGED', reviews: { codex: { rounds: 1, kept: 2, real: 1, false: 1, cost: 1, costUnknown: 0 } }, tests: [], events: [] },
      { issue: 2, title: 'b', pr: 12, state: 'MERGED', reviews: { codex: { rounds: 0, kept: 0, real: 0, false: 0, cost: 0.5, costUnknown: 0 } }, tests: [], events: [] },
    ],
  });
  const rowOf = (n) => two.split('\n').find((l) => l.startsWith(`| ${n} |`));
  assert.match(rowOf(1), /\| 2 \/ 1 \/ 1 \|/);
  assert.match(rowOf(2), /\| – \| – \|/);
  assert.doesNotMatch(rowOf(2), /0 \/ 0 \/ 0/);
  assert.match(body, /\*\*Reviews \(kept \/ real \/ false, all rounds\):\*\* Sonnet 4 \/ 4 \/ 0\n/);
  assert.match(body, /\*\*Cost so far:\*\* Sonnet \$0\.75 \(subscription, at API prices\) · Codex \$0\.53 \(platform key\)/);
});

// protects: a train-only reviewer's close-out (Claude) is paid for in the status, with no column (#251)
test("a Claude close-out's cost counts in the cost line, with no column", () => {
  const body = renderStatus({
    train: 187,
    repoUrl: 'https://github.com/o/r',
    updated: '2026-11-03T18:00:00Z',
    cars: [{ issue: 251, title: 'a', pr: 1, state: 'MERGED', reviews: { sonnet: { rounds: 1, kept: 0, real: 0, false: 0, cost: 1, costUnknown: 0 }, claude: { rounds: 0, kept: 0, real: 0, false: 0, cost: 12, costUnknown: 0 } }, tests: [], events: [] }],
  });
  assert.match(body, /\*\*Cost so far:\*\* Sonnet \$1\.00 \(subscription, at API prices\) · Claude \$12\.00 \(subscription, at API prices\) · Cloud Build/);
  assert.doesNotMatch(body, /Claude k\/r\/f/);
});
