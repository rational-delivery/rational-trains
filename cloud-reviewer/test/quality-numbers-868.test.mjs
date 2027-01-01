import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountSaid, carsSaid, commentsSaid } from '../../ci/test/fixtures/issue-gh.mjs';

import {
  branchPrs,
  combineCars,
  completeFiles,
  ensureTrainOptionNamed,
  manualCarFields,
  manualLineDone,
  markTrain,
  optionName,
  orphanOption,
  readTrain,
  renameTrainOptions,
  share,
  testsPassedPct,
  truthRef,
  withVersionOf,
} from '../../quality/project-fields.mjs';
import { moveStatus, timings } from '../../quality/statuses.mjs';
import { backstopStart, readyToDeploy } from '../car-report.mjs';
import { pickHistoryIssue } from '../../quality/history.mjs';
import { checkTables, runTables } from '../../quality/migration-ledger.mjs';
import { carCosts, rememberCostRows } from '../../quality/car-summary.mjs';
import { recompute, supersededRows } from '../../quality/backfill-human.mjs';
import { subIssues, updateTrainStatus } from '../../quality/train-status.mjs';
import { allPages } from '../../lib/code-host/github/gh/pages.mjs';

const TRAIN_FIELD = 'PVTSSF_lAHODiDm884BjIEozhku5XA';

function optionsBoard(options, { between = null } = {}) {
  let opts = options;
  let reads = 0;
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    const q = String(args.find((a) => String(a).startsWith('query=')) ?? '');
    if (q.startsWith('query=query { node(')) {
      reads += 1;
      const answer = JSON.stringify({ data: { node: { options: opts } } });
      if (reads === 1 && between) opts = between(opts);
      return answer;
    }
    if (q.includes('updateProjectV2Field')) {
      opts = [...q.matchAll(/\{ (?:id: "([^"]+)", )?name: "([^"]+)", color: (\w+), description: "([^"]*)" \}/g)].map(([, id, name, color, description]) => ({ id: id ?? 'oNew', name, color, description }));
      return JSON.stringify({ data: { updateProjectV2Field: { projectV2Field: { options: opts } } } });
    }
    if (args[0] === 'project' && args[1] === 'view') return 'P';
    if (args[0] === 'project' && args[1] === 'field-list') return JSON.stringify({ fields: [{ id: TRAIN_FIELD, name: 'Train', options: opts.map((o) => ({ id: o.id, name: o.name })) }] });
    return '{}';
  };
  return { gh, calls, options: () => opts, writes: () => calls.filter((a) => String(a.at(-1)).includes('updateProjectV2Field')).length };
}

test('K625-56aa06: a percentage short of the whole never reads 100', () => {
  assert.equal(testsPassedPct([{ tests_total: 4700, tests_passed: 4699, tests_skipped: 0 }]), 99.9);
  assert.equal(testsPassedPct([{ tests_total: 4700, tests_passed: 4700 }]), 100);
  assert.equal(testsPassedPct([{ tests_total: 1000, tests_passed: 995 }]), 99.5, 'an ordinary share keeps its rounding');
  assert.equal(share(199, 200), 99);
  assert.equal(share(200, 200), 100);
  assert.equal(share(1, 3), 33);
  const runs = [...Array.from({ length: 199 }, () => ({ verdict: 'PASSED' })), { verdict: 'FAILED' }];
  assert.equal(combineCars([{ car: { opened_at: '2026-10-01T00:00:00Z' }, tests: runs }, { car: { opened_at: '2026-10-02T00:00:00Z' }, tests: [] }])['Passed (%)'], 99);
});

test('K625-9f61c2: a last round with no findings list is not clean', () => {
  const ran = { sonnet: { ran: true, gate: 'PASS', changedRead: 1, changedFiles: 1 } };
  const clean = [{ head: 'h', ...ran, findings: [] }];
  assert.equal(readyToDeploy({ rounds: clean, testsPassed: true, head: 'h' }), true);
  assert.equal(readyToDeploy({ rounds: [{ head: 'h', ...ran }], testsPassed: true, head: 'h' }), false);
});

test("K625-87b3fb: production verified beats a Done only seen", () => {
  const events = [
    { stage: 'status_in_progress', ts: '2026-10-08T08:00:00Z' },
    { stage: 'status_ready', ts: '2026-10-08T10:00:00Z' },
    { stage: 'merged', ts: '2026-10-08T10:05:00Z' },
    { event_id: '#9:status_done:observed:2026-10-08T10:06:00.000Z', stage: 'status_done', ts: '2026-10-08T10:06:00Z' },
    { stage: 'production_verified', ts: '2026-10-08T12:00:00Z' },
  ];
  assert.equal(timings(events)['Release Time (min)'], 120);
  assert.equal(timings(events.filter((e) => e.stage !== 'production_verified'))['Release Time (min)'], 6);
  assert.equal(timings([...events, { event_id: '#9:status_done:release:x', stage: 'status_done', ts: '2026-10-08T11:00:00Z' }])['Release Time (min)'], 60);
});

test('K625-befafe: the backstop start is the first commit', () => {
  const now = new Date('2026-10-16T12:00:00Z');
  const view = { commits: [{ authoredDate: '2026-10-16T09:30:00Z' }, { authoredDate: '2026-10-16T08:15:00Z' }, { committedDate: '2026-10-16T10:00:00Z' }] };
  assert.equal(backstopStart(view, now).toISOString(), '2026-10-16T08:15:00.000Z');
  assert.equal(backstopStart({ commits: [{ authoredDate: 'nonsense' }] }, now), now);
  assert.equal(backstopStart({ commits: [{ authoredDate: '2026-10-17T00:00:00Z' }] }, now), now, 'a date after now is not taken');
  assert.equal(backstopStart(null, now), now);
});

test('K625-c0ebb7: an unknown Status is refused, not overwritten', async () => {
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    const q = String(args.find((a) => String(a).startsWith('query=')) ?? '');
    if (q.includes('fieldValueByName')) return JSON.stringify({ data: { repository: { issue: { projectItems: { nodes: [{ id: 'item', project: { number: 2 }, fieldValueByName: { name: 'Paused', updatedAt: '2026-10-16T08:00:00Z' } }] } } } } });
    return assert.fail(`no other call: ${args.join(' ')}`);
  };
  const recorded = [];
  for (const [status, from] of [['In Progress', null], ['Ready for Deployment', null], ['Done', null], ['In Progress', ['Todo']]]) {
    const r = await moveStatus(868, status, { gh, recordImpl: async (rows) => recorded.push(rows), source: 't', from });
    assert.equal(r.ok, false, status);
    assert.equal(r.refused, true, status);
    assert.match(r.error, /"Paused", which no tool sets/);
  }
  assert.equal(calls.filter((a) => String(a.at(-1)).startsWith('query=mutation')).length, 0, 'nothing written');
  assert.deepEqual(recorded, []);
});

test('K625-fdf668: an option that lost its description is found again', () => {
  const b = optionsBoard([
    { id: 'o1', name: '🛒 · 2026-10-12 · TS Setup · v0.5.8 ·', description: '', color: 'BLUE' },
    { id: 'o2', name: '🚅 · 2026-10-11 · Other · v0.5.7 ·', description: 'train #777', color: 'GRAY' },
  ]);
  const fields = [{ id: TRAIN_FIELD, name: 'Train', options: b.options().map((o) => ({ id: o.id, name: o.name })) }];
  const r = ensureTrainOptionNamed({ projectId: 'P', fields, train: 806, label: '🛒 · 2026-10-12 · TS Setup · v0.5.8 ·', gh: b.gh });
  assert.deepEqual(r, { id: 'o1', name: '🛒 · 2026-10-12 · TS Setup · v0.5.8 ·' });
  assert.equal(b.options().length, 2, 'no second option');
  assert.equal(b.options().find((o) => o.id === 'o1').description, 'train #806');
  assert.equal(orphanOption([{ id: 'y', name: '🛒 · 2026-10-12 · TS Setup ·', description: '' }], 806, '🛒 · 2026-10-12 · TS Setup · v0.5.8 ·')?.id, 'y');
  assert.equal(orphanOption([{ id: 'y', name: '🛒 · 2026-10-12 · TS Setup · v0.5.8 · 🫵⛏️ ·', description: '' }], 806, '🛒 · 2026-10-13 · TS Setup ·')?.id, 'y');
  assert.equal(orphanOption([{ id: 'x', name: '🛒 · 2026-10-12 · TS Setup ·', description: 'train #1' }], 806, '🛒 · d · TS Setup ·'), null);
  assert.throws(() => orphanOption([{ id: 'a', name: '🛒 · d1 · TS Setup ·' }, { id: 'b', name: '🛒 · d2 · TS Setup ·' }], 806, '🛒 · d · TS Setup ·'), /2 Train options with no description read as #806's/);
});

test('K734-2a2fed: the mark is written onto the options as they are now', () => {
  const b = optionsBoard([{ id: 'o1', name: '🚅 · 2026-10-09 · Train Ops · v0.5.2 ·', description: 'train #707', color: 'GRAY' }], {
    between: (opts) => [{ id: 'oNew2', name: '🛒 · 2026-10-16 · New ·', description: 'train #900', color: 'GRAY' }, { ...opts[0], name: '🚅 · 2026-10-09 · Train Ops (edited) · v0.5.2 ·' }],
  });
  b.gh(['api', 'graphql', '-f', `query=query { node(id: "${TRAIN_FIELD}") { x } }`]); // the slow loop's first read
  const renamed = renameTrainOptions((o) => (o.id === 'o1' ? `${o.name.slice(0, -2)} · 🫵⛏️ ·` : null), { gh: b.gh });
  assert.deepEqual([...renamed.values()], ['🚅 · 2026-10-09 · Train Ops (edited) · v0.5.2 · 🫵⛏️ ·']);
  assert.deepEqual(b.options().map((o) => o.name), ['🛒 · 2026-10-16 · New ·', '🚅 · 2026-10-09 · Train Ops (edited) · v0.5.2 · 🫵⛏️ ·']);
  const quiet = optionsBoard([{ id: 'o1', name: 'n ·', description: 'train #1', color: 'GRAY' }]);
  assert.equal(renameTrainOptions(() => null, { gh: quiet.gh }).size, 0);
  assert.equal(quiet.writes(), 0);
});

test('K734-712c3b: a squash-merged train branch is main', () => {
  const tip = 'a'.repeat(40);
  const gh = (merged) => (args) => {
    if (/\/compare\/main\.\.\./.test(args[1])) return '7';
    const of = { name: 'x', email: 'x@example.com', date: '2026-10-09T00:00:00Z' };
    if (/\/commits\/refs\/heads\//.test(args[1])) return JSON.stringify({ sha: tip, parents: [], author: null, commit: { message: '', author: of, committer: of } });
    if (args[1] === 'list' && args.join(' ').includes('--head train/0.5.5 --base main --state merged')) return JSON.stringify(merged.map((headRefOid) => ({ headRefOid, isCrossRepository: false })));
    return assert.fail(args.join(' '));
  };
  assert.equal(truthRef(['train/0.5.5'], { gh: gh([tip]) }), 'main', 'squash-merged, nothing since');
  assert.equal(truthRef(['train/0.5.5'], { gh: gh(['b'.repeat(40)]) }), 'train/0.5.5', 'pushed to after its merge');
  assert.equal(truthRef(['train/0.5.5'], { gh: gh([]) }), 'train/0.5.5', 'never merged: running');
  assert.throws(() => truthRef(['train/0.5.5'], { gh: (args) => (/compare/.test(args[1]) ? '7' : 'nonsense') }), /tip could not be read/);
});

test('K734-b4a146: every page of the sub-issues', () => {
  const node = (n) => ({ number: n, title: `car ${n}`, state: 'OPEN', repository: { nameWithOwner: 'example-owner/example-repo' } });
  const page = (from, to, next) => ({ nodes: Array.from({ length: to - from + 1 }, (_, i) => node(from + i)), pageInfo: { hasNextPage: Boolean(next), endCursor: next } });
  const pages = { null: page(1, 100, 'c1'), c1: page(101, 130, null) };
  const asked = [];
  const gh = (args) => {
    const q = String(args.find((a) => String(a).startsWith('query=')) ?? '');
    const after = q.match(/after: "([^"]+)"/)?.[1] ?? null;
    asked.push(after);
    assert.match(q, /subIssues\(first: 100/);
    return JSON.stringify({ data: { repository: { issue: { repository: { nameWithOwner: 'example-owner/example-repo' }, title: 'T', body: '', createdAt: '2026-10-16T00:00:00Z', subIssues: pages[after] } } } });
  };
  const t = readTrain(884, { gh });
  assert.equal(t.cars.length, 130);
  assert.deepEqual(asked, [null, 'c1']);
  const status = subIssues(884, { gh });
  assert.equal(status.issues.length, 130);
  assert.throws(() => allPages(page(1, 2, 'c'), () => null), /could not be read/);
  assert.throws(() => readTrain(884, { gh: () => JSON.stringify({ data: { repository: { issue: { title: 'T', body: '' } } } }) }), /sub-issues could not be read/);
});

test('K734-a095c0: a manual car written relabels its train', async () => {
  const b = optionsBoard([{ id: 'o1', name: '🚅 · 2026-10-09 · Watchlist · v0.5.1 · 🫵⛏️ ·', description: 'train #504', color: 'GRAY' }]);
  const gh = (args) => {
    if (args[0] === 'issue' && args[1] === 'view') return JSON.stringify({ closedAt: '2026-10-16T10:00:00Z', url: 'https://github.com/example-owner/example-repo/issues/505' });
    const q = String(args.find((a) => String(a).startsWith('query=')) ?? '');
    const repository = { nameWithOwner: 'example-owner/example-repo' };
    if (q.includes('parent { number')) return JSON.stringify({ data: { repository: { issue: { repository, parent: { number: 504, repository } } } } });
    if (q.includes('projectItems')) return JSON.stringify({ data: { repository: { issue: { url: 'u', projectItems: { nodes: [{ id: 'I', project: { number: 2 }, fieldValues: { nodes: [] } }] } } } } });
    if (q.includes('fieldValueByName')) return JSON.stringify({ data: { repository: { issue: { projectItems: { nodes: [] } } } } });
    return b.gh(args);
  };
  const opts = { post: true, gh, queryImpl: async () => [], sessionsImpl: async () => new Map(), recordImpl: async () => ({ ok: true }) };
  const r = await manualCarFields(505, { ...opts, markImpl: (train, o) => markTrain(train, { ...o, manualImpl: async () => ({ manual: false }) }) });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.mark, { train: 504, manual: false, renamed: true });
  assert.equal(b.options()[0].name, '🚅 · 2026-10-09 · Watchlist · v0.5.1 ·');
  assert.deepEqual((await markTrain(504, { gh, manualImpl: async () => ({ manual: null }) })), { manual: null, renamed: false });
  const failing = await manualCarFields(505, { ...opts, train: 504, markImpl: async () => { throw new Error('board down'); } });
  assert.equal(failing.ok, true);
  assert.equal(failing.mark, null);
});

test("K734-459f99: files past GitHub's 100 are priced", () => {
  const files = Array.from({ length: 100 }, (_, i) => ({ path: `apps/web/src/f${i}.js`, additions: 10, deletions: 0 }));
  const lines = [...files.map((f) => ({ path: f.path, additions: 10, deletions: 0, added: [], deleted: [] })), { path: 'apps/web/src/past.js', additions: 300, deletions: 0, added: [], deleted: [] }];
  const done = completeFiles(files, lines);
  assert.equal(done.unlisted, 1);
  assert.deepEqual(done.files.at(-1), { path: 'apps/web/src/past.js', additions: 300, deletions: 0 });
  assert.equal(completeFiles(files.slice(0, 99), lines).unlisted, 0, 'under the cap: GitHub has listed them all');
  assert.equal(completeFiles(files, null).unlisted, 0, 'no diff: nothing to add');
  const r = recompute({ cost: { pr: 1, human_hours: null }, car: { branch: 'feat/1-x' }, files, lines });
  assert.equal(r.unlisted, 1);
  assert.ok(r.why.some((w) => /1 files past GitHub's first 100, now priced \+/.test(w)), r.why.join(' / '));
});

test("K734-0e97c9: `none` closes a Manual line only as the whole line", () => {
  for (const line of ['none', 'None.', 'done', 'Done: all of it']) assert.equal(manualLineDone(line), true, line);
  for (const line of ['none until the release; then Owner applies x', 'none yet', 'nonetheless']) assert.equal(manualLineDone(line), false, line);
});

test("K734-0e97c9: a train branch's PRs come from GitHub too", () => {
  const asked = [];
  const gh = (args) => {
    asked.push(args);
    return JSON.stringify(args.includes('train/0.5.20') ? [{ number: 1150 }, { number: 1151 }] : []);
  };
  assert.deepEqual(branchPrs(['train/0.5.20', 'train/0.5.20', 'train/0.5.19'], { gh }), [1150, 1151]);
  assert.equal(asked.length, 2);
  assert.throws(() => branchPrs(['train/x'], { gh: () => '{"message":"Bad"}' }), /could not be read/);
});

test("K734-0e97c9: the backfill's guard finds the rows it superseded", () => {
  const fresh = new Map([[5, { pr: 5, recorded_at: '2026-10-16T10:00:00Z' }]]);
  const written = [{ pr: 5, recorded_at: '2026-10-16T10:00:10.000Z' }];
  const recent = [
    { pr: 5, source: 'project-fields', recorded_at: '2026-10-16T09:00:00Z' }, // before the read: it was the copy's source or older
    { pr: 5, source: 'project-fields', recorded_at: '2026-10-16T10:00:05Z' }, // meanwhile: superseded
    { pr: 5, source: 'project-fields', recorded_at: String(Date.parse('2026-10-16T10:00:07Z') / 1000) }, // meanwhile, as BigQuery gives it
    { pr: 6, source: 'project-fields', recorded_at: '2026-10-16T10:00:05Z' },
  ];
  const lost = supersededRows({ written, fresh, recent });
  assert.equal(lost.length, 1);
  assert.equal(lost[0].recorded_at, String(Date.parse('2026-10-16T10:00:07Z') / 1000));
  assert.deepEqual(supersededRows({ written, fresh, recent: recent.slice(0, 1) }), []);
});

test("#1181 C5: the guard repairs nothing for a PR with a row newer than the backfill's", () => {
  const fresh = new Map([[5, { pr: 5, recorded_at: '2026-10-16T10:00:00Z' }], [6, { pr: 6, recorded_at: '2026-10-16T10:00:00Z' }]]);
  const written = [{ pr: 5, recorded_at: '2026-10-16T10:00:10.000Z' }, { pr: 6, recorded_at: '2026-10-16T10:00:10.000Z' }];
  const recent = [
    { pr: 5, source: 'project-fields', recorded_at: '2026-10-16T10:00:05Z' }, // meanwhile: superseded by ours...
    { pr: 5, source: 'project-fields', recorded_at: String(Date.parse('2026-10-16T10:00:20Z') / 1000) }, // ...but this one is newer still
    { pr: 6, source: 'project-fields', recorded_at: '2026-10-16T10:00:05Z' }, // PR 6 has no newer row: repaired
  ];
  assert.deepEqual(supersededRows({ written: written.slice(0, 1), fresh, recent }), []);
  assert.deepEqual(supersededRows({ written, fresh, recent }).map((r) => r.pr), [6]);
});

test('K783-36fd29: the refusal names issues by number', () => {
  const r = pickHistoryIssue([{ number: 100, body: 'x' }, { number: 20, body: 'y' }, { number: 3, body: 'z' }]);
  assert.match(r.refuse, /^#3, #20, #100 carry the label/);
});

test('#1019: a kept name takes the Version line\'s number', () => {
  const old = '🚑💉 · 2026-10-13 · Ambulance #2 · v0.5.19 · 🫵⛏️ ·';
  assert.equal(optionName({ old, label: '🚑💉 · 2026-10-16 · Ambulance #2 · v0.5.20 ·', relabel: false, manual: true }), '🚑💉 · 2026-10-13 · Ambulance #2 · v0.5.20 · 🫵⛏️ ·');
  assert.equal(optionName({ old, label: '🚑💉 · 2026-10-16 · Ambulance #2 ·', relabel: false, manual: null }), old, 'a label with no version moves none');
  assert.equal(withVersionOf('🚅 · d · N · 🚩 ·', '🚅 · d · N · v0.5.3 ·'), '🚅 · d · N · 🚩 ·', 'a name with no version is not given one here');
  assert.equal(withVersionOf('🚅 · d · Older · v0.1.224–0.1.233 ·', '🚅 · d · Older · v0.1.224–0.1.240 ·'), '🚅 · d · Older · v0.1.224–0.1.240 ·');
});

test('K590-e6afba: --tables checks the grants, and its exit code', async () => {
  const seen = [];
  const answer = (row) => async (url, init) => (seen.push(JSON.parse(init.body).query), { ok: true, status: 200, json: async () => [row] });
  const all = { terms_acceptances: true, 'terms_acceptances:SELECT': true, 'terms_acceptances:INSERT': true };
  const ok = await checkTables(['terms_acceptances'], { token: 't', fetchImpl: answer(all) });
  assert.equal(ok.ok, true);
  assert.match(seen[0], /has_table_privilege\('authenticated', to_regclass\('public\.terms_acceptances'\), 'SELECT'\) as "terms_acceptances:SELECT"/);
  assert.match(seen[0], /has_any_column_privilege\('authenticated', to_regclass\('public\.terms_acceptances'\), 'INSERT'\)/);
  const ungranted = await checkTables(['terms_acceptances'], { token: 't', fetchImpl: answer({ ...all, 'terms_acceptances:INSERT': false }) });
  assert.equal(ungranted.ok, false);
  assert.deepEqual(ungranted.envs.prod.ungranted, ['terms_acceptances INSERT']);
  const missing = await checkTables(['terms_acceptances'], { token: 't', fetchImpl: answer({ terms_acceptances: false, 'terms_acceptances:SELECT': null }) });
  assert.deepEqual([missing.envs.dev.missing, missing.envs.dev.ungranted], [['terms_acceptances'], []], 'a missing table is missing, not ungranted');
  const lines = [];
  const log = (l) => lines.push(l);
  assert.equal(await runTables('terms_acceptances', { check: async (t) => checkTables(t, { token: 't', fetchImpl: answer(all) }), log }), 0);
  assert.match(lines.at(-1), /^== tables on prod: terms_acceptances present, SELECT and INSERT granted to authenticated$/);
  assert.equal(await runTables('terms_acceptances', { check: async (t) => checkTables(t, { token: 't', fetchImpl: answer({ ...all, 'terms_acceptances:SELECT': false }) }), log }), 1);
  assert.match(lines.at(-1), /^!! tables on prod: NOT GRANTED to authenticated: terms_acceptances SELECT$/);
  assert.equal(await runTables('terms_acceptances', { check: async (t) => checkTables(t, { token: 't', fetchImpl: async () => ({ ok: false, status: 500 }) }), log }), 1, 'unread');
  assert.equal(await runTables('', { log }), 2);
  assert.equal(await runTables('x', { check: async () => { throw new Error('a table name is letters'); }, log }), 1);
});

test('K573 §2: the summary counts the cost rows just written', () => {
  const stored = [
    { pr: 1, recorded_at: '1760000000', api_price_usd: '2.000', session_cost_usd: '0.000', human_hours: '3' },
    { pr: 2, recorded_at: '1760000000', api_price_usd: '5.000', session_cost_usd: '4.000', human_hours: '6' },
  ];
  const fresh = new Map();
  rememberCostRows([{ pr: 2, car_issue: 9, recorded_at: '2026-10-16T10:00:00.000Z', api_price_usd: '7.500', session_cost_usd: '6.000', human_hours: 6.5 }, { pr: 3, car_issue: 9, recorded_at: '2026-10-16T10:00:00.000Z', api_price_usd: null, session_cost_usd: '1.000', human_hours: 1 }], fresh);
  assert.deepEqual(carCosts(stored, 9, { fresh }), { api_price_usd: 9.5, api_unknown: 1, session_cost_usd: 7, session_unknown: 0, human_hours: 10.5 });
  assert.equal(carCosts([{ ...stored[1], recorded_at: '1960000000' }], 9, { fresh }).api_price_usd, 5, 'pr 3 has no price: the sum is of the known');
  assert.equal(carCosts([], 9, { fresh: new Map() }), null);
  assert.equal(carCosts(stored, 10, { fresh }).api_price_usd, 7, "another car's rows are not counted");
});

test('K573 §3: a superseded refresh writes nothing', async () => {
  const writes = [];
  const ghRaw = (args) => {
    if (args[0] === 'api' && args[1] === 'user') return accountSaid('me');
    if (args[0] === 'api' && args[1] === '--paginate') return commentsSaid([{ id: 1, body: '<!-- train-status -->\nold', login: 'me' }]);
    if (args[0] === 'api' && args[1] === '-X') return (writes.push(args), '');
    if (args[0] === 'issue' && args[1] === 'comment') return (writes.push(args), '');
    return '';
  };
  const gh = () => carsSaid([{ number: 868, title: 'car', state: 'OPEN' }]);
  const queryImpl = async () => [];
  const r = await updateTrainStatus(884, { post: true, gh, ghRaw, token: 't', queryImpl, beat: null, latest: () => false });
  assert.deepEqual([r.ok, r.superseded, writes.length], [true, true, 0]);
  const down = await updateTrainStatus(884, { post: true, gh, ghRaw, token: 't', queryImpl: async () => { throw new Error('503'); }, beat: null, latest: () => false });
  assert.deepEqual([down.ok, writes.length], [false, 0]);
});

test('K573 §1: an older PR run last writes the same numbers', () => {
  const older = { car: { opened_at: '2026-10-07T08:00:00Z', version: '0.1.173', merged_at: '2026-10-07T09:00:00Z' }, tests: [{ verdict: 'PASSED' }] };
  const newer = { car: { opened_at: '2026-10-07T12:00:00Z', version: '0.1.176', merged_at: '2026-10-07T13:00:00Z' }, tests: [{ verdict: 'FAILED' }, { verdict: 'PASSED' }] };
  const a = combineCars([older, newer]);
  assert.deepEqual(a, combineCars([newer, older]));
  assert.equal(a.Version, '0.1.176');
  assert.equal(a['Test runs'], 3);
});
