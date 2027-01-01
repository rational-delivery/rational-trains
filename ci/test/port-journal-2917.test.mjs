// @ts-check
// A file of its own (#2917): the journal's tools on the fakes together, which no one module's test holds.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { backfillReviews } from '../../quality/backfill-reviews.mjs';
import { backfill as backfillStatuses } from '../../quality/backfill-statuses.mjs';
import { budgetOf } from '../../quality/backfill-railgun.mjs';
import { checkJournal } from '../../quality/journal-check.mjs';
import { portsOn } from '../../quality/host.mjs';
import { stampTrainCars } from '../../quality/prod-verify.mjs';
import { fillManualCars, markTrain, observeStatus } from '../../quality/project-fields.mjs';
import { syncRows } from '../../quality/reviews.mjs';
import { moveStatus } from '../../quality/statuses.mjs';
import { syncPr } from '../../quality/sync.mjs';
import { gapLines, trainBoard } from '../../quality/train-board.mjs';
import { recordCar } from '../../cloud-reviewer/car-report.mjs';
import { fakeCi, fakeHost, fakeTracker } from '../../lib/code-host/fake.mjs';
import { listed, placesIn } from '../../lib/code-host/outside.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

// No board in this file; an unset number falls back to the checkout's own file, so `none` says it outright.
process.env.RT_BOARD_NUMBER = 'none';

const [HEAD, MERGE, FIX] = ['a', 'b', 'c'].map((c) => c.repeat(40));
const [FILED, OPENED, PUSHED, MERGED, LIVE] = ['01T08', '02T08', '02T09', '02T10', '02T11'].map((at) => `2026-12-${at}:00:00Z`);
const [TRAIN, CAR, OTHER] = [2500, 2510, 2511];
const noGh = () => assert.fail('no gh');
const PAGES = 'https://dash.example/pages/view/acme-app/1';

/** A pull request of today's GraphQL answer, and the same one in the fakes' world. */
const NODE = {
  ...{ number: 7, title: 'v0.5.1.0 feat: a car (#2510)', state: 'MERGED', url: 'https://code.example/pull/7', createdAt: OPENED, mergedAt: MERGED },
  ...{ headRefName: `feat/${CAR}-a-car`, headRefOid: HEAD, baseRefName: 'main', mergeCommit: { oid: MERGE } },
  closingIssuesReferences: { nodes: [{ number: OTHER, url: 'https://tracker.example/issues/2511', createdAt: FILED, body: '', parent: null }, { number: CAR, url: 'https://tracker.example/issues/2510', createdAt: FILED, body: '**Developer effort:** xhigh', parent: { number: TRAIN, body: '**Round 1 reviewers:** sonnet' } }] },
  commits: { nodes: [{ commit: { oid: HEAD, committedDate: FILED } }, { commit: { oid: FIX, committedDate: PUSHED } }] },
};
const RUN = { id: 1, app: { slug: 'cloudflare-workers-and-pages' }, name: 'Cloudflare Pages: acme-app', status: 'completed', conclusion: 'success', started_at: MERGED, completed_at: LIVE, details_url: PAGES };
const links = NODE.closingIssuesReferences.nodes.map(({ parent, ...i }) => ({ ...i, train: parent }));
const commit = (/** @type {string} */ sha, /** @type {string} */ at) => ({ sha, parents: [], message: '', authoredAt: at, committedAt: at, authors: [] });
const PR = { number: 7, title: NODE.title, state: 'MERGED', url: NODE.url, createdAt: OPENED, mergedAt: MERGED, branch: NODE.headRefName, head: HEAD, base: 'main', mergeCommit: MERGE, links, commits: [commit(HEAD, FILED), commit(FIX, PUSHED)] };
const APPS = { [MERGE]: [{ id: '1', app: RUN.app.slug, name: RUN.name, conclusion: 'success', url: PAGES, startedAt: MERGED, completedAt: LIVE }] };
const ISSUES = [
  { number: TRAIN, url: 'https://tracker.example/issues/2500', title: 'A train', state: 'OPEN', createdAt: FILED, body: '**Round 1 reviewers:** sonnet' },
  { number: CAR, url: 'https://tracker.example/issues/2510', title: 'A car', state: 'CLOSED', createdAt: FILED, body: '**Developer effort:** xhigh' },
];

/** @param {{ prs?: object[], apps?: object, issues?: object[], cars?: Record<number, number[]>, more?: object }} world @returns {any} */
const portsWith = ({ prs = [PR], apps = APPS, issues = ISSUES, cars = { [TRAIN]: [CAR] }, more = {} }) => ({
  codeHost: fakeHost(/** @type {any} */ ({ prs, ...more })),
  ci: fakeCi(/** @type {any} */ ({ apps })),
  tracker: fakeTracker(/** @type {any} */ ({ issues, cars })),
});

/** @param {any} ports @param {number} [pr] */
async function synced(ports, pr = 7) {
  /** @type {any} */
  let rows = null;
  const quiet = { env: {}, defaultsImpl: async () => null, ranImpl: () => null, sessionsImpl: async () => new Map([[CAR, {}]]), warn: () => {}, capImpl: () => null, railgunImpl: async () => ({ ok: true }) };
  const r = await syncPr(pr, /** @type {any} */ ({ gh: noGh, ports, recordImpl: async (/** @type {any} */ t) => ((rows = t), { ok: true }), ...quiet }));
  return { r, rows };
}
/** A row without the moment it was written. @param {any} row */
const kept = ({ recorded_at: _, ...row }) => row;

// protects: [2917-a02b93] a car's row or event that changes a key or a value once the ports read it (unit)
test("[2917-a02b93] the rows made from the fakes are those of today's answer, column for column", async () => {
  const today = { ...syncRows(NODE, [RUN]) };
  const { r, rows } = await synced(portsWith({}));
  assert.equal(r.ok, true, r.error);
  assert.deepEqual([rows.cars.map(kept), rows.car_events.map(kept)], [[kept(today.car)], today.events.map(kept)]);
  assert.deepEqual([rows.cars[0].car_issue, rows.cars[0].train_issue, rows.car_events.map((/** @type {any} */ e) => e.stage)], [CAR, TRAIN, ['issue_opened', 'pr_opened', 'fix_pushed', 'merged', 'live']]);

  const node = { ...NODE, closingIssuesReferences: { nodes: [] } };
  const named = await synced(portsWith({ prs: [{ ...PR, links: [] }] }));
  assert.deepEqual(kept(named.rows.cars[0]), kept(syncRows({ ...node, namedIssue: NODE.closingIssuesReferences.nodes[1] }, [RUN]).car), 'a car its branch names, with its train');
  const unread = await synced(portsWith({ prs: [{ ...PR, branch: 'by-hand', title: 'no car named', links: null, closes: [CAR] }] }));
  assert.deepEqual([unread.r.ok, unread.rows], [false, null], 'links that were not read name no car, and no row');
  assert.match(unread.r.error, /its car unread/);
  assert.match((await synced(portsWith({}), 8)).r.error, /no PR #8/);
});

// protects: [2917-a02b93] a release's live rows, a status's or the journal's own check read otherwise through the ports (unit)
test("[2917-a02b93] a release's live rows, the backfilled moves and the journal's check come from the fakes too", async () => {
  const release = { ...PR, number: 9, title: 'v0.5.1.0 train: A train (#2500)', branch: 'train/0.5.1', links: [{ number: TRAIN, url: 'u', createdAt: FILED, body: '', train: null }] };
  const ports = portsWith({ prs: [{ ...PR, base: 'train/0.5.1' }, release] });
  /** @type {any[]} */
  const wrote = [];
  const quiet = { subsImpl: () => ({ issues: [{ number: CAR, state: 'CLOSED' }] }), fieldsImpl: async () => ({ ok: true, values: {} }), summaryImpl: null, readCarImpl: async () => ({ car: {}, events: [] }), sessionsImpl: async () => new Map(), statusImpl: async () => {}, token: 't', sleep: () => {}, log: () => {} };
  const r = await stampTrainCars(9, /** @type {any} */ ({ post: true, gh: noGh, ports, recordImpl: async (/** @type {any} */ t) => (wrote.push(...t.car_events), { ok: true }), ...quiet }));
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(wrote.map((e) => [e.event_id, e.stage, e.pr, new Date(e.ts).toISOString(), e.head, e.branch]), [['7:live:acme-app', 'live', 7, new Date(LIVE).toISOString(), MERGE, PR.branch]]);

  const started = { id: 'c1', author: 'owner', standing: 'owner', body: `**Car 1 (#${CAR}) started:** now`, url: 'u', createdAt: OPENED, edited: false };
  const { tracker } = portsWith({ issues: [{ ...ISSUES[0], comments: [started] }, ISSUES[1]] });
  const { rows } = await backfillStatuses(TRAIN, /** @type {any} */ ({ gh: noGh, tracker, queryImpl: async () => [], token: 't' }));
  assert.deepEqual(rows.map((/** @type {any} */ e) => [e.stage, e.detail, new Date(e.ts).toISOString()]), [['status_in_progress', `#${CAR}`, new Date(OPENED).toISOString()]]);

  const checked = await checkJournal(/** @type {any} */ ({ trains: [TRAIN], token: 't', gh: noGh, ports: () => ports, deployment: null, box: null, queryImpl: async () => [] }));
  assert.ok(checked.lines.some((l) => l.includes(`#${TRAIN}`) && l.includes('PR #7')), checked.lines.join('\n'));
  assert.ok(!checked.lines.some((l) => /could not be read: no gh/.test(l)), checked.lines.join('\n'));
});

// protects: [2917-46e15c] a deployment with no board whose tools ask the host for one, and fail or wait on it (unit)
test('[2917-46e15c] without a board nothing asks for one', async () => {
  /** @type {string[]} */
  const asked = [];
  const { tracker } = portsWith({});
  const plan = { data: { repository: { issue: { repository: { nameWithOwner: REPO }, title: 'A train', body: `| 1 | #${CAR}: a car |`, createdAt: FILED, subIssues: { nodes: [{ number: CAR, title: 'A car', state: 'CLOSED', repository: { nameWithOwner: REPO } }], pageInfo: { hasNextPage: false } } } } } };
  const gh = (/** @type {string[]} */ args) => (asked.push(args.join(' ')), args[1] === 'graphql' ? JSON.stringify(plan) : assert.fail(args.join(' ')));
  const recordImpl = async () => ({ ok: true });
  const read = () => [];
  assert.equal(await observeStatus(CAR, /** @type {any} */ ({ gh, recordImpl })), null);
  assert.equal((await moveStatus(CAR, 'In Progress', /** @type {any} */ ({ gh, recordImpl, read, source: 't' }))).moved, true, 'the journal has the move');
  assert.deepEqual(await fillManualCars(TRAIN, { gh, token: 't', queryImpl: async () => [] }), []);
  assert.deepEqual(await markTrain(TRAIN, /** @type {any} */ ({ gh, token: 't', manualImpl: async () => ({ manual: true }) })), { manual: true, renamed: false });
  assert.deepEqual(asked, []);
  const board = await trainBoard(TRAIN, /** @type {any} */ ({ post: true, gh, json: gh, tokenImpl: () => 't' }));
  assert.deepEqual([board.ok, /** @type {any} */ (board).board, [.../** @type {any} */ (board).numbers]], [true, 'off', [[CAR, 1]]]);
  assert.equal(asked.length, 1, "the train's plan alone");
  assert.doesNotMatch(asked.join('\n'), /project/i);
  assert.equal(tracker.board, null);
  const [line] = gapLines(TRAIN, { unlinked: [CAR] });
  assert.match(line, /link it \(gh api -X POST repos\/\{owner\}\/\{repo\}\/issues\/2500\/sub_issues -F sub_issue_id=<#2510's id>\)$/);
});

const MINE = ['sync', 'project-fields', 'journal-check', 'prod-verify', 'backfill-human', 'backfill-railgun', 'backfill-statuses', 'board', 'statuses', 'train-board', 'train-options', 'write-test-run', 'replay-selection', 'backfill-reviews', 'train-marks', 'host'].map((f) => `quality/${f}.mjs`);

// protects: [2917-f011ed] a gh call, an import of the adapter or an address back in one of the journal's tools (unit)
test("[2917-f011ed] none of the journal's places is left outside the ports, and its list is gone", () => {
  const root = systemRoot();
  const found = placesIn(MINE.map((file) => ({ file, rel: file })), (/** @type {any} */ f) => fs.readFileSync(path.join(root, typeof f === 'string' ? f : (f.file ?? f.rel)), 'utf8'));
  assert.deepEqual(found.map((p) => `${p.at} ${p.kind}`), []);
  assert.deepEqual(listed().filter((e) => MINE.includes(e.file) || e.list === 'journal.txt'), []);
});

const stats = (/** @type {object} */ o = {}) => ({ ran: true, stale: null, model: 'claude-sonnet-5-6', effort: 'high', gate: 'PASS', kept: 1, real: 1, false: 0, design: 0, unchecked: 0, pending: 0, realCritical: 0, dropped: 0, uncheckable: 0, both: 0, changedRead: 1, changedFiles: 1, seconds: 60, costUsd: 0.1, tokens: null, refusedTools: [], ...o });
const totals = { sonnet: { rounds: 1, kept: 1, real: 1, false: 0, seconds: 60, costUsd: 0.1 } };
const report = (/** @type {object} */ sonnet = {}) => ({ id: 'r', author: 'owner', standing: 'owner', url: 'u', createdAt: OPENED, edited: false, body: `<!-- car-report -->\n## Car report\n<!-- car-report-data ${JSON.stringify({ pr: 7, version: '0.5.1.0', totals: { sonnet: { ...totals.sonnet, ...sonnet } } })} -->` });
const finding = { id: 'S1', model: 'Sonnet', kind: 'kept', severity: 'P1', title: 'a crash loses the flag', where: 'a.mjs:1', verdict: 'real', note: '', also: [] };

/** @param {object[]} comments @param {Record<string, any>} [o] */
async function backfilled(comments, o = {}) {
  /** @type {Record<string, any[]>} */
  const tables = {};
  const recordImpl = async (/** @type {Record<string, any[]>} */ t) => {
    for (const [name, rows] of Object.entries(t)) (tables[name] ??= []).push(...rows);
    return { ok: true };
  };
  const unsaid = { ...PR, number: 8, comments: [{ ...report(), body: 'no report' }] };
  const host = fakeHost(/** @type {any} */ ({ prs: [unsaid, { ...PR, comments }] }));
  const record = (/** @type {number} */ pr, /** @type {any} */ car, /** @type {any} */ given) => recordCar(pr, car, { ...given, recordImpl, syncImpl: async () => ({ ok: true }), roundsImpl: async () => ({ own: { ok: true } }) });
  /** @type {any[]} */
  const built = [];
  const buildImpl = (/** @type {any} */ given) => (built.push(given), { rounds: [{ head: HEAD, sonnet: stats(), findings: o.findings ?? [finding] }], store: {}, lateRows: [], files: { dir: '/nowhere' } });
  const r = await backfillReviews(/** @type {any} */ ({ host, record, buildImpl, loadImpl: async () => ({ refusal: null }), log: () => {}, ...o }));
  return { r, tables, built, calls: host.calls.map((c) => c[0]) };
}

// protects: [2917-b07da3] a backfill that needs gh, misses a report, or writes half of a car whose numbers differ (unit)
test('[2917-b07da3] the review backfill finds and writes one pull request on the fakes, and a mismatch writes no row', async (t) => {
  t.mock.method(process.stderr, 'write', () => true);
  const whole = await backfilled([report()]);
  assert.deepEqual(whole.r, { wrote: 1, skipped: [] }, 'the one with a report in its comments');
  assert.deepEqual([whole.tables.review_runs, whole.tables.findings].map((rows) => rows.map((r) => [r.pr, r.source, r.car_issue])), [[[7, 'backfill', CAR]], [[7, 'backfill', CAR]]]);
  assert.deepEqual([whole.built[0].view, whole.built[0].version, whole.built[0].at], [{ headRefName: PR.branch, headRefOid: HEAD }, '0.5.1.0', null]);
  assert.equal(whole.calls[0], 'prsSaying');

  const dry = await backfilled([report()], { dryRun: true });
  assert.deepEqual([dry.r, dry.tables], [{ wrote: 1, skipped: [] }, {}]);
  const wrongTotals = await backfilled([report({ kept: 2 })]);
  assert.deepEqual([wrongTotals.r, wrongTotals.tables], [{ wrote: 0, skipped: ['#7: sonnet kept: rows 1, posted 2'] }, {}]);
  const lost = await backfilled([report()], { findings: [] });
  assert.deepEqual([lost.r.wrote, lost.tables], [0, {}]);
  assert.match(lost.r.skipped[0], /^#7: its findings do not add up/);

  const named = await backfilled([report()], { prs: [8] });
  assert.deepEqual([named.r, named.calls.includes('prsSaying')], [{ wrote: 0, skipped: ['#8: no car report'] }, false], '--prs looks at those alone');
  assert.deepEqual((await backfilled([report()], { prs: [] })).r, { wrote: 0, skipped: [] }, 'and at none when it names none');
  const refused = await backfilled([report()], { loadImpl: async () => ({ refusal: 'its rounds are gone' }) });
  assert.deepEqual([refused.r.skipped, refused.tables], [['#7: its rounds are gone'], {}]);
});

// protects: a load that waits for a limit its host never named, or takes a budget it could not read for none (unit)
test("a host that names no budget is never waited for, and one that did not answer is a failure", () => {
  assert.deepEqual([budgetOf(fakeHost({ lacks: ['budget'] })), budgetOf(fakeHost({})), budgetOf(fakeHost({ budget: { remaining: 3, reset: 9 } }))], [null, null, { remaining: 3, reset: 9 }]);
  assert.throws(() => budgetOf(fakeHost({ fail: { budget: 'error' } })), /budget failed/);
});

// protects: a runner that answers JSON, not text, read as an empty answer; or a call that leaves the repository to the folder it runs in (unit)
test("the ports take a caller's runner whether it answers text or JSON, and name the repository", () => {
  const answer = { number: 7, title: 'a car' };
  for (const said of [answer, JSON.stringify(answer)]) {
    /** @type {string[][]} */
    const calls = [];
    const found = portsOn((args) => (calls.push(args), said)).codeHost.pr(7, ['title']);
    assert.deepEqual([found.ok && found.value, calls], [{ title: 'a car' }, [['pr', 'view', '7', '--repo', REPO, '--json', 'title']]]);
  }
});
