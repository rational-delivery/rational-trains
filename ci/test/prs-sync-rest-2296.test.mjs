import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ghJson } from '../../quality/gh.mjs';
import { stampTrainCars } from '../../quality/prod-verify.mjs';
import { syncRows } from '../../quality/reviews.mjs';
import { fetchCar, syncPr } from '../../quality/sync.mjs';

const MERGE = 'a'.repeat(40);
const LIMIT = 'GraphQL: API rate limit already exceeded for user ID 1.';
const RELEASE = { number: 703, title: 'v0.5.1.0 train: Watchlist (#504)', state: 'MERGED', headRefName: 'train/0.5.1', baseRefName: 'main', createdAt: '2026-10-09T12:44:48Z', mergedAt: '2026-10-09T12:55:54Z', mergeCommit: { oid: MERGE }, closingIssuesReferences: { nodes: [] }, namedIssue: { number: 504 } };
const RUNS = [{ app: { slug: 'cloudflare-workers-and-pages' }, name: 'Cloudflare Pages: acme-app', status: 'completed', conclusion: 'success', completed_at: '2026-10-09T12:58:04Z', details_url: 'https://dash.cloudflare.com/x' }];

const rest = (number, ref, [created, merged], body = '') => ({ number, title: `car ${number}`, state: merged ? 'closed' : 'open', html_url: `https://github.com/o/r/pull/${number}`, body, created_at: created, merged_at: merged, head: { ref, sha: 'b'.repeat(40) }, base: { ref: 'train/0.5.1' }, merge_commit_sha: 'c'.repeat(40) });
const PAGES = [
  [rest(648, 'fix/548-flake', ['2026-10-09T03:17:50Z', '2026-10-09T04:00:00Z'], 'Closes #548'), rest(650, 'feat/500-data', ['2026-10-09T03:31:43Z', '2026-10-09T04:10:00Z']), rest(670, 'feat/500-more', ['2026-10-09T06:00:00Z', null])],
  [rest(661, 'feat/500-data-fix', ['2026-10-09T05:00:00Z', '2026-10-09T05:30:00Z']), { ...rest(671, 'feat/548-retry', ['2026-10-09T07:00:00Z', null]), state: 'closed' }, rest(680, 'feat/999-elsewhere', ['2026-10-09T02:00:00Z', '2026-10-09T02:30:00Z'])],
];
const graphqlNode = (r) => ({ number: r.number, title: r.title, headRefName: r.head.ref, createdAt: r.created_at, closingIssuesReferences: { nodes: [{ number: Number(r.head.ref.split('/')[1].split('-')[0]), parent: { number: 504 } }] } });
const MERGED = PAGES.flat().filter((r) => r.merged_at).map(graphqlNode);
const NEXT = 'https://api.github.com/repositories/1/pulls?base=train%2F0.5.1&state=all&per_page=100&page=2';

/** GitHub as gh answers it: GraphQL lists the merged PRs (or refuses, by `refuse`), REST lists all of them in two pages. */
function github({ transport, refuse = false }) {
  const s = { graphql: 0, restPages: /** @type {string[]} */ ([]) };
  const run = (_, argv) => {
    if (argv[1] === 'graphql' && !argv.includes('base=train/0.5.1')) return JSON.stringify({ data: { repository: { issue: null } } });
    if (argv[1] === 'graphql') {
      s.graphql += 1;
      if (refuse) throw Object.assign(new Error('Command failed'), { stderr: LIMIT });
      return JSON.stringify({ data: { repository: { pullRequests: { pageInfo: { hasNextPage: false }, nodes: MERGED } } } });
    }
    if (argv[1] === '--include') {
      s.restPages.push(argv[2]);
      const second = argv[2] === NEXT;
      assert.ok(second || /\/pulls\?base=train%2F0\.5\.1&state=all&per_page=100$/.test(argv[2]), argv[2]);
      return `HTTP/2.0 200 OK\n${second ? '' : `Link: <${NEXT}>; rel="next"\n`}\n${JSON.stringify(PAGES[second ? 1 : 0])}`;
    }
    if (/\/check-runs\?/.test(argv[1])) return JSON.stringify({ check_runs: RUNS });
    throw new Error(`unexpected gh ${argv.join(' ')}`);
  };
  const gh = (args, input, opts = {}) => ghJson(args, input, { ...opts, run, env: { ...process.env, RT_CODE_HOST_TRANSPORT: transport }, limitDir: null, onLimit: () => null, sleep: () => {}, waits: [] });
  return { s, gh };
}

const quietly = async (work) => {
  const write = process.stderr.write;
  let said = '';
  process.stderr.write = (text) => ((said += String(text)), true);
  try {
    return { r: await work(), said };
  } finally {
    process.stderr.write = write;
  }
};

const stamp = (gh, over = {}) =>
  stampTrainCars(703, {
    gh,
    fetchImpl: () => ({ node: RELEASE }),
    subsImpl: () => ({ issues: [{ number: 548, state: 'CLOSED' }, { number: 500, state: 'CLOSED' }] }),
    recordImpl: async () => ({ ok: true }),
    readCarImpl: async (n) => ({ car: { pr: n }, events: [], reviews: [], tests: [] }),
    fieldsImpl: async () => ({ ok: true, values: {} }),
    summaryImpl: null,
    sessionsImpl: async () => new Map(),
    statusImpl: async () => {},
    closeImpl: () => assert.fail('nothing to close'),
    token: 't',
    sleep: () => {},
    log: () => {},
    ...over,
  });

// protects: [2296-b7dcb5] a release over REST stamping an unmerged PR, or a different set of cars than GraphQL would
test('[2296-b7dcb5] both forms list the same merged pull requests of a train branch, unmerged ones left out', async () => {
  const seen = {};
  for (const [name, o] of Object.entries({ graphql: { transport: 'graphql' }, rest: { transport: 'rest' }, turned: { transport: 'graphql-then-rest', refuse: true } })) {
    const g = github(o);
    const { r } = await quietly(() => stamp(g.gh));
    assert.equal(r.ok, true, r.error);
    seen[name] = { cars: r.cars.map((c) => [c.issue, c.pr]), others: r.others.map((c) => [c.issue, c.pr]), live: r.rows.map((x) => x.event_id).sort() };
    assert.deepEqual([g.s.graphql, g.s.restPages.length], { graphql: [1, 0], rest: [0, 2], turned: [1, 2] }[name], name);
  }
  assert.deepEqual(seen.graphql, { cars: [[548, 648], [500, 661]], others: [[999, 680]], live: ['648:live:acme-app', '650:live:acme-app', '661:live:acme-app'] });
  assert.deepEqual(seen.rest, seen.graphql);
  assert.deepEqual(seen.turned, seen.graphql);
});

const restRepo = ({ pr, issues = {} }) => {
  const s = { graphql: 0, calls: /** @type {string[]} */ ([]) };
  const run = (_, argv) => {
    s.calls.push(argv.join(' '));
    if (argv[1] === 'repos/{owner}/{repo}') return JSON.stringify({ name: 'r', full_name: 'o/r', owner: { node_id: 'O_1', login: 'o' }, html_url: 'https://github.com/o/r' });
    if (argv[1] === 'graphql') {
      s.graphql += 1;
      throw new Error('GraphQL was asked');
    }
    if (argv[1] === `repos/o/r/pulls/${pr.number}`) return JSON.stringify(pr);
    if (argv[1] === `repos/o/r/pulls/${pr.number}/commits?per_page=100`) return JSON.stringify([{ sha: 'd'.repeat(40), commit: { committer: { date: '2026-10-09T06:00:00Z' } } }]);
    const issue = /^repos\/o\/r\/issues\/(\d+)$/.exec(argv[1])?.[1];
    if (issue && issues[issue]) return JSON.stringify(issues[issue]);
    if (/\/check-runs\?/.test(argv[1])) return JSON.stringify({ check_runs: [] });
    throw new Error(`unexpected gh ${argv.join(' ')}`);
  };
  const gh = (args, input, opts = {}) => ghJson(args, input, { ...opts, run, env: { ...process.env, RT_CODE_HOST_TRANSPORT: 'rest' }, limitDir: null, onLimit: () => null });
  return { s, gh };
};

const KEYWORDS = 'Tidies the docs.\n\nCloses #548, fixes #500.';
const UNNAMED = { ...rest(701, 'chore/tidy', ['2026-10-09T05:00:00Z', '2026-10-09T07:00:00Z'], KEYWORDS), base: { ref: 'main' } };
const ISSUES = {
  548: { number: 548, html_url: 'https://github.com/o/r/issues/548', created_at: '2026-10-01T00:00:00Z', body: 'the car', pull_request: null, parent_issue_url: 'https://api.github.com/repos/o/r/issues/504' },
  504: { number: 504, html_url: 'https://github.com/o/r/issues/504', created_at: '2026-09-30T00:00:00Z', body: 'the train', pull_request: null, parent_issue_url: null },
};

// protects: [2296-526f97] a keyword or a mention read over REST naming the car, the train, a release stamp or a closure
test('[2296-526f97] over REST two keyword-closed issues are candidates only, and a car comes only from its own branch', async () => {
  const g = restRepo({ pr: UNNAMED, issues: ISSUES });
  const { node } = fetchCar(701, { gh: g.gh });
  assert.equal(node.closingIssuesReferences, undefined, 'closingIssuesReferences stays unread');
  assert.deepEqual(node.closingCandidates, [548, 500]);
  assert.deepEqual([syncRows(node).car.car_issue, syncRows(node).car.train_issue], [null, null]);
  assert.deepEqual([g.s.graphql, g.s.calls.filter((c) => /issues\//.test(c))], [0, []]);

  const written = [];
  const { r, said } = await quietly(() => syncPr(701, { gh: g.gh, recordImpl: async (t) => (written.push(t), { ok: true }), defaultsImpl: async () => null, ranImpl: () => null, railgunImpl: async () => ({ ok: true }), capImpl: () => null, env: {} }));
  assert.deepEqual([r.ok, written], [false, []], 'a row with no car would replace the car\'s own in cars_latest');
  assert.match(r.error, /read over REST, its car unread/);
  assert.match(said, /PR #701 read over REST: its closing references unread, #548 #500 candidates only/);

  const verified = restRepo({ pr: { ...UNNAMED, number: 702, head: { ref: 'fix/548-flake', sha: 'b'.repeat(40) }, body: 'Closes #500' }, issues: ISSUES });
  const car = syncRows(fetchCar(702, { gh: verified.gh }).node).car;
  assert.deepEqual([car.car_issue, car.train_issue], [548, 504], "the branch's issue and its parent, read from the issue itself");

  const release = { ...UNNAMED, number: 703, title: 'v0.5.1.0 release', head: { ref: 'train/0.5.1', sha: MERGE }, body: 'Closes #504' };
  const { r: held } = await quietly(() => stamp(restRepo({ pr: release }).gh, { fetchImpl: fetchCar, recordImpl: async () => assert.fail('no row from a candidate') }));
  assert.equal(held.ok, false);
  assert.match(held.error, /read over REST, which has no closing references: the train it releases is unread/);
});

// protects: [2296-b7dcb5] a refused later page re-read over REST dropping a car GraphQL's closing references confirmed on page one
test('[2296-b7dcb5] a later page answered over REST keeps the car an earlier GraphQL page confirmed', async () => {
  const unnamed = { ...rest(648, 'chore/flake', ['2026-10-09T03:17:50Z', '2026-10-09T04:00:00Z']), title: 'deflake' };
  let pages = 0;
  const run = (_, argv) => {
    if (argv[1] === 'graphql' && !argv.includes('base=train/0.5.1')) return JSON.stringify({ data: { repository: { issue: null } } });
    if (argv[1] === 'graphql' && argv.some((a) => a.startsWith('after='))) throw Object.assign(new Error('Command failed'), { stderr: LIMIT });
    if (argv[1] === 'graphql') return JSON.stringify({ data: { repository: { pullRequests: { pageInfo: { hasNextPage: true, endCursor: 'c1' }, nodes: [{ ...graphqlNode(unnamed), closingIssuesReferences: { nodes: [{ number: 548, parent: { number: 504 } }] } }] } } } });
    if (argv[1] === '--include') return (pages += 1), `HTTP/2.0 200 OK\n\n${JSON.stringify([unnamed, PAGES[1][0]])}`;
    if (/\/check-runs\?/.test(argv[1])) return JSON.stringify({ check_runs: RUNS });
    throw new Error(`unexpected gh ${argv.join(' ')}`);
  };
  const gh = (args, input, opts = {}) => ghJson(args, input, { ...opts, run, env: { ...process.env, RT_CODE_HOST_TRANSPORT: 'graphql-then-rest' }, limitDir: null, onLimit: () => null, sleep: () => {}, waits: [] });
  const { r } = await quietly(() => stamp(gh));
  assert.equal(r.ok, true, r.error);
  assert.equal(pages, 1);
  assert.deepEqual(r.cars.map((c) => [c.issue, c.pr]), [[548, 648], [500, 661]]);
});
