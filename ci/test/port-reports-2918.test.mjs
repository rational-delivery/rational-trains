// Imported first: the made-up names, before the code it tests.
// A file of its own (#2918): the reports on the fakes together, which no one module's test holds.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { fakeHost, fakeTracker } from '../../lib/code-host/fake.mjs';
import { listed, placesIn } from '../../lib/code-host/outside.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { carSummary, mySummary } from '../../quality/car-summary.mjs';
import { updateHistory } from '../../quality/history.mjs';
import { postSizeStatus, readPrSize, SIZE_CONTEXT } from '../../quality/pr-size.mjs';
import { recordRailgun } from '../../quality/railgun.mjs';
import { DISCOVERY_LABEL, postDiscovery, SLICES_MARK } from '../../quality/railgun-report.mjs';
import { STATUS_MARK } from '../../quality/ride.mjs';
import { HISTORY_MARK, SUMMARY_MARK } from '../../quality/summary.mjs';
import { updateTrainStatus } from '../../quality/train-status.mjs';

const NOW = '2026-12-31T09:00:00.000Z';
const AT = '2026-12-30T08:00:00Z';
const [TRAIN, CAR, KNOWN, HISTORY, FOUND] = [700, 710, 720, 557, 773];
const [HEAD, FIX, JOINED] = ['a', 'b', 'c'].map((c) => c.repeat(40));
const at = (n) => `https://github.com/${REPO}/issues/${n}`;
const noGh = (args) => assert.fail(`gh was asked ${args.join(' ')}`);

const said = (id, author, body) => ({ id: String(id), author, standing: 'owner', body, url: `u#${id}`, createdAt: AT, edited: false });
const issue = (number, title, body, more = {}) => ({ number, title, body, url: at(number), state: 'OPEN', createdAt: AT, ...more });
const ISSUES = () => [
  issue(TRAIN, 'Autopilot session Port', `| # | car |\n|---|---|\n| 1 | #${CAR} a car |\n`, { comments: [said(1, 'someone', `${STATUS_MARK}\nnot mine`), said(2, 'owner', `${STATUS_MARK}\nold`)] }),
  issue(CAR, 'A car', '', { state: 'CLOSED', comments: [said(3, 'owner', `quoted: ${SUMMARY_MARK}`)] }),
  issue(KNOWN, `Known issues from train #${TRAIN}`, '- [ ] one\n- [ ] two\n- [x] three\n', { labels: ['P3'] }),
  issue(HISTORY, 'Quality history', `${HISTORY_MARK}\nold`, { labels: ['quality-history', 'ops'] }),
  issue(FOUND, 'Discovery', '', { labels: [DISCOVERY_LABEL] }),
];
const world = (more = {}) => fakeTracker({ issues: ISSUES(), cars: { [TRAIN]: [CAR] }, ...more });
const commentsOf = (tracker, n) => tracker.world.issues.find((i) => i.number === n).comments;

/** GitHub's own answers over the same world, for the text the reports have there. */
function gh(args) {
  const rows = ISSUES();
  const labels = args.flatMap((a, i) => (args[i - 1] === '--label' ? [a] : []));
  const repository = { nameWithOwner: REPO };
  if (args[1] === 'list') return JSON.stringify(rows.filter((r) => labels.every((l) => r.labels?.includes(l))).map((r) => ({ ...r, labels: (r.labels ?? []).map((name) => ({ name })) })));
  if (args[1] === 'view') return JSON.stringify(rows.find((r) => r.number === Number(args[2])));
  if (args[1] === 'graphql') return JSON.stringify({ data: { repository: { issue: { ...rows[0], repository, subIssues: { nodes: [{ ...rows[1], repository }], pageInfo: { hasNextPage: false } } } } } });
  if (args[1] === 'user') return JSON.stringify({ id: 1, login: 'owner' });
  if (args.includes('--paginate')) {
    const of = rows.find((r) => args[2].includes(`/issues/${r.number}/comments`));
    return (of.comments ?? []).map((c) => JSON.stringify({ id: Number(c.id), login: c.author, body: c.body, url: c.url, created: AT, updated: AT, association: 'OWNER' })).join('\n');
  }
  return args[1] === 'comment' ? `${at(args[2])}#issuecomment-9` : '';
}

const PR = { pr: 7, car_issue: CAR, train_issue: TRAIN, version: null, branch: `feat/${CAR}-a-car`, state: 'MERGED', opened_at: AT, merged_at: '2026-12-30T10:00:00Z', merge_commit: HEAD };
const SPEED = { repo: REPO, first_pr: 7, car_issue: CAR, train_issue: TRAIN, developer_model: 'opus', rg_net: 100, rg_gross: 120, horizon: 'H1', code_add: 90, tests_add: 30 };
/** One train of one merged car, its scorecard, its speed. */
async function queryImpl(q) {
  const sql = q.bigquery ?? q;
  if (/FROM\s*`\S+\.v_train_scorecard`/.test(sql)) return [{ train_issue: TRAIN, released: true, release_version: '0.8.15', started_at: AT }];
  if (sql.includes('.v_railgun_trains`')) return [{ repo: REPO, train_issue: TRAIN, speed: 50, lines: 120, hours: 2.4, cars: 1, cars_with_go: 1, cars_with_lines: 1, peak_cars: 1 }];
  if (sql.includes('q.* EXCEPT')) return [SPEED];
  if (sql.includes('.v_trains`')) return [{ train_issue: TRAIN, started_at: AT, cars: 1 }];
  return /\.cars_latest` WHERE (pr = 7|car_issue IN)/.test(sql) ? [{ ...PR }] : [];
}
const READ = { token: 't', queryImpl, now: NOW };

/** @param {() => any} fn */
async function heard(t, fn) {
  const lines = [];
  const mock = t.mock.method(process.stderr, 'write', (line) => (lines.push(String(line)), true));
  try {
    return [await fn(), lines.join('')];
  } finally {
    mock.mock.restore();
  }
}

// protects: [2918-349a2e] a status that reads or links otherwise on another host, or is posted beside the old one (integration)
test('[2918-349a2e] the status comment is the same text on the fake as on GitHub, and its own comment is edited in place', async () => {
  const status = (o) => updateTrainStatus(TRAIN, { ...READ, beat: null, configured: [], ...o });
  const tracker = world();
  const [there, here] = [await status({ gh, ghRaw: gh }), await status({ post: true, gh: noGh, ghRaw: noGh, tracker })];
  assert.deepEqual([there.ok, here.ok, here.body], [true, true, there.body]);
  for (const part of [`](https://github.com/${REPO}/issues/${CAR})`, '**Scorecard**', 'known issues open 2', `[Quality history](${at(HISTORY)})`]) assert.ok(here.body.includes(part), `${part}\n${here.body}`);
  assert.deepEqual(commentsOf(tracker, TRAIN).map((c) => c.body), [`${STATUS_MARK}\nnot mine`, here.body]);
});

// protects: [2918-349a2e] a history or a discovery comment that loses a title, a known issue or its place on another host (integration)
test('[2918-349a2e] the history and the discovery comment are the same text on the fake as on GitHub, each in its place', async (t) => {
  const history = (o) => updateHistory({ ...READ, post: true, syncImpl: async () => ({ ok: true }), on: () => true, writes: () => 'bigquery', ...o });
  const tracker = world();
  const [[there], [here]] = [await heard(t, () => history({ ghImpl: gh })), await heard(t, () => history({ ghImpl: noGh, tracker }))];
  assert.deepEqual([there.ok, here.ok, here.issue, here.body], [true, true, HISTORY, there.body]);
  assert.match(here.body, /\) Port \|/, 'the title, its prefix off');
  assert.equal(tracker.world.issues.find((i) => i.number === HISTORY).body, here.body);
  assert.deepEqual(here.discovery, { ok: true, issue: FOUND, edited: false });
  assert.deepEqual(postDiscovery(`${SLICES_MARK}\nnew`, { tracker }), { ok: true, issue: FOUND, edited: true });
  assert.deepEqual(commentsOf(tracker, FOUND).map((c) => c.body), [`${SLICES_MARK}\nnew`]);

  const none = world({ issues: ISSUES().slice(0, 3), fail: { createLabel: 'error', pinIssue: 'error' } });
  const [made] = await heard(t, () => history({ tracker: none }));
  const [first] = none.world.issues.slice(3);
  assert.deepEqual([made.issue, first.body, first.labels.slice(0, 2)], [first.number, made.body, ['quality-history', 'ops']], 'made where there is none, its label there already');
});

// protects: [2918-349a2e] a summary put on the wrong comment, or a car's size and lines counted otherwise through the port (integration)
test("[2918-349a2e] a car's summary, size and lines are the same on the fakes", async (t) => {
  const tracker = world();
  const [once, twice] = [await carSummary(7, { ...READ, post: true, tracker }), await carSummary(7, { ...READ, post: true, tracker })];
  assert.deepEqual([once.ok, once.issue, twice.body], [true, CAR, once.body]);
  assert.deepEqual(commentsOf(tracker, CAR).map((c) => c.body), [`quoted: ${SUMMARY_MARK}`, once.body]);
  assert.equal(mySummary(CAR, { tracker }).body, once.body);

  const files = [{ path: 'src/a.js', additions: 2, deletions: 1, patch: '@@ -1 +1,2 @@\n-a();\n+b();\n+// c' }, { path: 'src/new.js', previous: 'src/old.js' }];
  const commit = (sha, parents) => ({ sha, parents, message: 'm', authoredAt: AT, committedAt: AT, authors: [] });
  const codeHost = fakeHost({
    prs: [{ number: 7, head: HEAD, state: 'MERGED', title: 'a car', branch: PR.branch, files, commits: [commit(FIX, [HEAD]), commit(JOINED, [HEAD, FIX])] }],
    changed: { [FIX]: [{ path: 'src/a.js', previous: null, change: 'modified', additions: 2, deletions: 1, patch: null }, { path: 'src/b.js', previous: null, change: 'added', additions: 3, deletions: 0, patch: null }] },
  });
  const size = readPrSize(7, { codeHost });
  assert.deepEqual([size.files, size.pureRenames, size.bare, size.comments, size.added.comments], [2, 1, 2, 1, 1]);
  assert.deepEqual([1, 2].map(() => postSizeStatus(HEAD, size, undefined, { codeHost })), ['set', 'kept']);
  assert.deepEqual(codeHost.world.statuses[HEAD].map((s) => [s.context, s.state]), [[SIZE_CONTEXT, 'success']]);

  let tables = null;
  const r = await recordRailgun({ number: 7, mergedAt: AT, headRefOid: HEAD }, { gh: noGh, codeHost, env: {}, seenImpl: async () => null, recordImpl: async (rows) => ((tables = rows), { ok: true }) });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(tables.car_diffs.map((d) => [d.path, d.previous_path, d.status, d.additions, d.comment_additions]), [['src/a.js', null, 'modified', 2, 1], ['src/new.js', 'src/old.js', 'renamed', 0, null]]);
  assert.deepEqual(tables.car_commits.map((c) => [c.sha, c.path, c.parents, c.additions, c.deletions]), [[FIX, 'src/a.js', 1, 2, 1], [FIX, 'src/b.js', 1, 3, 0], [FIX, null, 1, 5, 1], [JOINED, null, 2, null, null]]);

  codeHost.world.fail = { commits: '250 commits of #7 were read, the most GitHub lists' };
  tables = null;
  const [long, words] = await heard(t, () => recordRailgun({ number: 7, mergedAt: AT, headRefOid: HEAD }, { codeHost, env: {}, seenImpl: async () => null, recordImpl: async (rows) => ((tables = rows), { ok: true }) }));
  assert.deepEqual([long.ok, tables.car_diffs.length, tables.car_commits], [false, 2, []], 'its files are kept');
  assert.match(words, /its commits were not read: 250 commits/);
});

// protects: [2918-e95040] a status comment that stops being refreshed and no line says why (unit)
test("[2918-e95040] a comment the host refused to edit is said, with the host's reason and never the command", async (t) => {
  const why = 'gh: Resource not accessible by integration (HTTP 403)';
  const status = (o) => heard(t, () => updateTrainStatus(TRAIN, { ...READ, post: true, beat: null, configured: [], ...o }));
  const [r, lines] = await status({ tracker: world({ fail: { editComment: why } }) });
  assert.deepEqual([r.ok, r.error], [false, `the comment on #${TRAIN} was not edited: ${why}`]);
  assert.ok(lines.includes(`== train status: not refreshed (${r.error})`), lines);
  assert.ok(lines.includes(`#${TRAIN}: the last status stands with no word that it is stale (the comment on #${TRAIN} was not edited: ${why})`), lines);

  const refusing = (args) => {
    if (args.includes('PATCH')) throw Object.assign(new Error(`Command failed: gh ${args.join(' ')}\n${why}`), { stderr: `${why}\n` });
    return gh(args);
  };
  assert.equal((await status({ gh: refusing, ghRaw: refusing }))[0].error, r.error);

  const [summary, told] = await heard(t, () => carSummary(7, { ...READ, post: true, tracker: world({ fail: { comment: why } }) }));
  assert.equal(summary.ok, false);
  assert.ok(told.includes(`PR #7 not posted (the comment on #${CAR} was not made: ${why})`), told);
  const [found, words] = await heard(t, () => postDiscovery('x', { tracker: world({ fail: { comment: why } }) }));
  assert.deepEqual([found.ok, words.includes(why)], [false, true]);
});

const MINE = ['train-status', 'history', 'railgun-report', 'railgun', 'car-summary', 'pr-size', 'reviews', 'train-reviews', 'host'].map((f) => `quality/${f}.mjs`);

// protects: [2918-28fba0] a gh call, an import of the adapter or an address back in one of the reports (unit)
test("[2918-28fba0] none of the reports' places is left outside the ports, and their list is gone", () => {
  const files = MINE.map((rel) => ({ rel, file: path.join(systemRoot(), rel) }));
  assert.deepEqual(placesIn(files, (file) => fs.readFileSync(file, 'utf8')).map((p) => `${p.file}:${p.at} ${p.text}`), []);
  assert.deepEqual(listed().filter((e) => MINE.includes(e.file) || e.list === 'reports.txt'), []);
});
