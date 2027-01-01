import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { onBoards, statesOnBoard } from '../../lib/code-host/github/board.mjs';
import { githubTracker } from '../../lib/code-host/github/issues.mjs';
import { ghWithin, queueExec, restTracker } from '../../train/gh-bounded.mjs';

const REPO = 'owner/name';
const value = (r) => (assert.equal(r.ok, true, r.reason), r.value);
const failure = (stderr) => Object.assign(new Error('Command failed: gh'), { stderr });
const node = (number, title, repo = REPO) => ({ number, title, state: 'OPEN', repository: { nameWithOwner: repo } });
const row = (number, title, more = {}) => ({ number, title, state: 'open', html_url: 'u', repository_url: `https://api.github.com/repos/${REPO}`, parent_issue_url: `https://api.github.com/repos/${REPO}/issues/1`, ...more });

/** The tracker over `answer`, each call kept; a query asks its REST twin first where `twins`. */
function over(answer, { twins = false, transport = 'graphql' } = {}) {
  const calls = [];
  const gh = (args, input, opts) => {
    const twin = twins && args[1] === 'graphql' ? opts?.twinOf?.() : null;
    if (twin) return twin.compound((argv) => gh(argv));
    calls.push(args);
    return JSON.stringify(answer(args));
  };
  return { calls, tracker: githubTracker({ gh, repo: REPO, env: { RT_CODE_HOST_TRANSPORT: transport } }) };
}

// protects: a vehicle missed because the title search was cut short, or one of another repository taken for it (unit)
test('the open issues by title are every page of the search, over GraphQL and over REST, and a count its rows do not reach is refused', () => {
  const pages = [[node(3, 'Autopilot train: C'), node(9, 'Autopilot train: other', 'owner/other')], [node(5, 'AUTOPILOT cart: E'), node(4, 'no such words')]];
  const search = (issueCount) => ([, , , query]) => {
    const at = query.includes('after: "2"') ? 1 : 0;
    return { data: { search: { issueCount, pageInfo: { hasNextPage: !at, endCursor: '2' }, nodes: pages[at] } } };
  };
  const titled = (tracker) => tracker.issues({ state: 'open', title: 'Autopilot' }, ['number', 'title']);
  const whole = over(search(4));
  assert.deepEqual(value(titled(whole.tracker)), [{ number: 5, title: 'AUTOPILOT cart: E' }, { number: 3, title: 'Autopilot train: C' }]);
  assert.match(whole.calls[0][3], /search\(query: "repo:owner\/name is:issue is:open in:title \\"Autopilot\\"", type: ISSUE, first: 100\)/);
  assert.match(titled(over(search(5)).tracker).reason, /was read only in part \(4 of 5\)$/);

  const rest = (more) => over(() => [{ total_count: 2, incomplete_results: false, items: [row(3, 'Autopilot train: C'), row(6, 'Autopilot PR', { pull_request: {} }), row(5, 'Autopilot cart: E')], ...more }], { twins: true });
  const read = rest({});
  assert.deepEqual(value(titled(read.tracker)).map((i) => i.number), [5, 3]);
  assert.deepEqual(read.calls, [['api', '--paginate', '--slurp', `search/issues?q=${encodeURIComponent(`repo:${REPO} is:issue is:open in:title "Autopilot"`)}&per_page=100`]]);
  for (const more of [{ incomplete_results: true }, { total_count: 3 }]) assert.equal(titled(rest(more).tracker).ok, false, JSON.stringify(more));
});

// protects: the last train that closed missed behind a full page of titles that only look alike (unit)
test('a few closed issues by title are those updated last, and a full page with a row that is none of them is read whole', () => {
  const closed = (first) => {
    const seen = [];
    const { tracker } = over(([, , , query]) => {
      seen.push(/first: (\d+)/.exec(query)[1]);
      const nodes = query.includes('sort:updated-desc') ? first : [node(1, 'Autopilot A'), node(2, 'Autopilot B'), node(3, 'autopilots')];
      return { data: { search: { issueCount: 3, pageInfo: { hasNextPage: false, endCursor: null }, nodes } } };
    });
    return [value(tracker.issues({ state: 'closed', title: 'Autopilot ', limit: 2 }, ['number'])).map((i) => i.number), seen];
  };
  assert.deepEqual(closed([node(1, 'Autopilot A'), node(2, 'Autopilot B')]), [[2, 1], ['2']]);
  assert.deepEqual(closed([node(3, 'autopilots'), node(2, 'Autopilot B')]), [[2, 1], ['2', '100']]);
});

// protects: a tick's bodies spent from GraphQL's hourly points, or a train's cars of another repository read as this one's (unit)
test("under the REST transport an issue, a label's issues and a train's cars are REST's own calls, and a list with no REST form is gh's", () => {
  const numbers = { 7: row(7, 'Seven'), 8: row(8, 'A pull request', { pull_request: {} }) };
  const answer = (args) => {
    const url = args.at(-1);
    if (args[0] === 'issue') return [{ number: 7, title: 'Seven' }];
    if (/issues\/\d+$/.test(url)) return numbers[url.split('/').at(-1)] ?? (() => { throw failure(url.endsWith('/6') ? 'gh: Not Found (HTTP 404)' : 'gh: Server Error (HTTP 502)'); })();
    if (url.includes('/sub_issues')) return [[row(2, 'A car', url.includes('/5/') ? { repository_url: 'https://api.github.com/repos/owner/other' } : {})]];
    return [[row(7, 'Seven'), row(8, 'A pull request', { pull_request: {} })]];
  };
  const { tracker, calls } = over(answer, { transport: 'rest' });
  assert.deepEqual([7, 8, 6].map((n) => value(tracker.issue(n, ['title']))), [{ title: 'Seven' }, null, null], 'a pull request is no issue, and neither is a number GitHub does not have');
  assert.equal(tracker.issue(9, ['title']).ok, false, 'one that did not answer is no missing issue');
  assert.deepEqual(value(tracker.issues({ state: 'open', labels: ['P1', 'a b'] }, ['number'])), [{ number: 7 }]);
  assert.deepEqual(value(tracker.carsOf(1, ['number', 'state'])), [{ number: 2, state: 'OPEN' }]);
  assert.match(tracker.carsOf(5, ['number']).reason, /^owner\/other#2 is of another repository/);
  assert.deepEqual(calls.map((c) => c.at(-1)), [7, 8, 6, 9].map((n) => `repos/${REPO}/issues/${n}`).concat(`repos/${REPO}/issues?state=open&labels=P1,a%20b&per_page=100`, `repos/${REPO}/issues/1/sub_issues?per_page=100`, `repos/${REPO}/issues/5/sub_issues?per_page=100`));
  value(tracker.issues({ state: 'open', limit: 3 }, ['number', 'title']));
  assert.deepEqual(calls.at(-1).slice(0, 2), ['issue', 'list']);
});

// protects: a train that GitHub does not have, or whose board could not be read, taken for one that is on no board (unit)
test("a train's board items come with the node id that puts it on a board, and many issues' states with theirs, each in one call", () => {
  const calls = [];
  const gh = (repository) => (args) => (calls.push(args[3]), JSON.stringify({ data: { repository } }));
  const items = { nodes: [{ id: 'PVTI_7' }] };
  assert.deepEqual(onBoards(7, { gh: gh({ issue: { id: 'I_7', projectItems: items } }) }), { id: 'I_7', projectItems: items });
  assert.throws(() => onBoards(7, { gh: gh({ issue: null }) }), /^Error: no issue #7$/);
  assert.throws(() => onBoards(7, { gh: gh({ issue: { id: 'I_7' } }) }), /#7's board items could not be read/);
  calls.length = 0;
  const issue = { number: 7, state: 'OPEN', projectItems: items };
  assert.deepEqual(statesOnBoard([7, 8, 9], { gh: gh({ i7: issue, i8: { number: 8, state: 'MERGED' } }) }), { 7: issue, 8: { number: 8, state: 'MERGED' }, 9: null });
  assert.equal(calls.length, 1);
});

// protects: the tick waiting out a rate limit it did not choose to, once its reads go through a port (unit)
test("a port's call waits no longer than its caller's own time, and the queue's runner takes the host's command alone", () => {
  const waits = (budget) => {
    const seen = [];
    const gh = ghWithin(budget, { now: () => 0, gh: (_args, _input, opts) => (seen.push(opts.waits), JSON.stringify(row(7, 'Seven'))) });
    assert.deepEqual(value(restTracker(gh).issue(7, ['title'])), { title: 'Seven' });
    return seen;
  };
  assert.deepEqual([waits(100_000), waits(0)], [[[30_000, 60_000]], [[]]]);
  const ran = [];
  const exec = queueExec((cmd, args, opts) => (ran.push([cmd, opts.waits]), 'said'), () => assert.fail('it slept'));
  assert.deepEqual([exec('git', ['status'], { waits: ['git'] }), exec('gh', ['api', 'user'], { waits: [] })], ['said', 'said']);
  assert.deepEqual(ran, [['git', ['git']], ['gh', undefined]], 'git is run as it came; gh through the wrapper, which keeps the waits');
});
