import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { config } from '../../lib/config.mjs';
import { ghRun } from '../../lib/code-host/github/gh/run.mjs';
import { STATUS_ITEMS } from '../../lib/code-host/github/board.mjs';
import { parentOf, subIssuesOf } from '../../lib/code-host/github/issues.mjs';
import { readTails, readTrain as signalTrain } from '../../train/signal.mjs';
import { discovery } from '../../train/signal-journal.mjs';
import { trainAndCars } from '../../train/settings.mjs';
import { readTrain as guardTrain } from '../../quality/project-fields.mjs';
import { subIssues } from '../../quality/train-status.mjs';
import { issueSaid } from './fixtures/issue-gh.mjs';

const TRAIN = 500;
const at = (i) => `2026-12-${String(1 + (i % 28)).padStart(2, '0')}T10:00:00Z`;
const CARS = Array.from({ length: 120 }, (_, i) => ({ number: 1001 + i, title: `car ${i}`, state: i % 3 ? 'open' : 'closed', body: i % 7 ? `body ${i}` : null, created_at: at(i), updated_at: at(i + 3), status: i % 4 ? 'In Progress' : null }));
const ISSUES = new Map([[TRAIN, { number: TRAIN, title: 'Autopilot train: 0.9.0', state: 'open', body: '**State:** running', created_at: at(1), updated_at: at(2), status: 'In Progress' }], ...CARS.map((c) => /** @type {[number, any]} */ ([c.number, { ...c, parent: TRAIN }]))]);
const LIMIT = 'GraphQL: API rate limit already exceeded for user ID 1.';

/** @param {any} r */
const restOf = (r) => ({ number: r.number, title: r.title, state: r.state, body: r.body, created_at: r.created_at, updated_at: r.updated_at, closed_at: null, node_id: `I_${r.number}`, html_url: `https://github.com/${config().repo}/issues/${r.number}`, repository_url: `https://api.github.com/repos/${config().repo}`, sub_issues_summary: { total: r.number === TRAIN ? CARS.length : 0 }, ...(r.parent ? { parent_issue_url: `https://api.github.com/repos/${config().repo}/issues/${r.parent}` } : {}) });

/** GraphQL's value of one selection. @type {Record<string, (r: any) => unknown>} */
const GRAPHQL = {
  number: (r) => r.number,
  title: (r) => r.title,
  state: (r) => r.state.toUpperCase(),
  body: (r) => r.body ?? '',
  createdAt: (r) => r.created_at,
  updatedAt: (r) => r.updated_at,
  id: (r) => `I_${r.number}`,
  repository: () => ({ nameWithOwner: config().repo }),
  projectItems: (r) => ({ nodes: [{ project: { number: config().boardNumber }, fieldValueByName: r.status ? { name: r.status } : null }] }),
};

/** The selections a GraphQL selection set names, GraphQL's own way. @param {string} text */
function picked(text) {
  const plain = text.replace(STATUS_ITEMS, ' projectItems ').replace('repository { nameWithOwner }', ' repository ');
  return plain.split(/\s+/).filter((k) => Object.hasOwn(GRAPHQL, k));
}
/** @param {any} r @param {string[]} keys */
const nodeOf = (r, keys) => Object.fromEntries(keys.map((k) => [k, GRAPHQL[k](r)]));

const TRAINS = [
  { number: 610, title: 'Autopilot train: 0.9.1', state: 'open' },
  { number: 611, title: 'Autopilot train: 0.9.2', state: 'open' },
  { number: 612, title: 'Autopilot cart: Pane', state: 'closed' },
];

/**
 * GitHub with the train, its 120 cars, the board's Status and the title searches, both ways; GraphQL refused where
 * `limited`, the open search incomplete over REST where `incomplete`, its count `count`. Every GraphQL query kept.
 */
function github({ limited = false, incomplete = false, count = null } = {}) {
  const asked = /** @type {string[]} */ ([]);
  const search = (q, first) => {
    const list = TRAINS.filter((t) => (/\bis:open\b/.test(q) ? t.state === 'open' : t.state === 'closed'));
    return { list: list.slice(0, first), total: count ?? list.length };
  };
  const graphql = (q) => {
    asked.push(q);
    if (limited) throw Object.assign(new Error('Command failed'), { stderr: LIMIT });
    const s = /search\(query: ("(?:[^"\\]|\\.)*"), type: ISSUE, first: (\d+)/.exec(q);
    if (s) {
      const { list, total } = search(JSON.parse(s[1]), Number(s[2]));
      return { data: { search: { issueCount: total, pageInfo: { hasNextPage: false, endCursor: null }, nodes: list.map((t) => ({ number: t.number, title: t.title, state: t.state.toUpperCase(), repository: { nameWithOwner: config().repo } })) } } };
    }
    const n = Number(/issue\(number: (\d+)\)/.exec(q)?.[1]);
    const issue = ISSUES.get(n);
    if (!issue) return { data: { repository: { issue: null } } };
    if (q.includes('parent { number }')) return { data: { repository: { issue: { parent: issue.parent ? { number: issue.parent } : null } } } };
    if (q.includes(`issue(number: ${n}) { projectItems(first: 10)`)) return { data: { repository: { issue: { projectItems: { nodes: [{ id: `PVTI_${n}`, project: { id: 'PVT_test', number: 2 }, fieldValues: { nodes: [{ name: issue.status, updatedAt: at(9), field: { id: 'F_status', name: 'Status' } }] } }] } } } } };
    const after = Number(/after: "c(\d+)"/.exec(q)?.[1] ?? 0);
    const own = q.slice(q.indexOf(`issue(number: ${n}) {`) + `issue(number: ${n}) {`.length, q.indexOf('subIssues('));
    const fields = q.slice(q.indexOf('nodes { ') + 8, q.lastIndexOf(' } pageInfo'));
    const page = CARS.slice(after, after + 100);
    const more = after + 100 < CARS.length;
    return { data: { repository: { issue: { ...nodeOf(issue, picked(own)), subIssues: { nodes: page.map((c) => nodeOf(ISSUES.get(c.number), picked(fields))), pageInfo: { hasNextPage: more, endCursor: more ? `c${after + 100}` : null } } } } } };
  };
  const rest = (argv) => {
    const url = String(argv.find((a, i) => i > 0 && !String(a).startsWith('-')));
    const [path, query = ''] = url.split('?');
    const p = new URLSearchParams(query);
    const slurp = argv.includes('--slurp');
    const one = /^repos\/[^/]+\/[^/]+\/issues\/(\d+)$/.exec(path);
    if (one && ISSUES.has(Number(one[1]))) return restOf(ISSUES.get(Number(one[1])));
    const subs = /^repos\/[^/]+\/[^/]+\/issues\/(\d+)\/sub_issues$/.exec(path);
    if (subs && slurp) return Number(subs[1]) === TRAIN ? [CARS.slice(0, 100).map(restOf), CARS.slice(100).map(restOf)] : [[]];
    if (path === `users/${config().repoOwner}`) return { login: config().repoOwner, type: 'User' };
    if (/projectsV2\/\w+\/fields$/.test(path) && slurp) return [[{ id: 77, node_id: 'F_status', name: 'Status', data_type: 'single_select' }]];
    if (/projectsV2\/\w+\/items$/.test(path) && slurp && p.get('fields') === '77') return [[...ISSUES.values()].map((r) => ({ node_id: `PVTI_${r.number}`, content_type: 'Issue', content: restOf(r), fields: r.status ? [{ id: 77, name: 'Status', value: { name: { raw: r.status } } }] : [] }))];
    if (path === 'search/issues') {
      const q = p.get('q') ?? '';
      const { list, total } = search(q, Number(p.get('per_page')));
      const page = { total_count: total, incomplete_results: incomplete && /\bis:open\b/.test(q), items: list.map((t) => ({ ...restOf({ ...t, body: null }), state: t.state })) };
      return slurp ? [page] : page;
    }
    throw new Error(`unexpected gh ${argv.join(' ')}`);
  };
  const run = (/** @type {string} */ _, /** @type {string[]} */ argv) => {
    if (argv[0] === 'issue') return issueSaid(ISSUES.get(Number(argv[2])).body, nodeOf(ISSUES.get(Number(argv[2])), ['number', 'title', 'state']));
    return JSON.stringify(argv[1] === 'graphql' ? graphql(String(argv.find((a) => String(a).startsWith('query='))).slice(6)) : rest(argv));
  };
  return { asked, run };
}

/** gh as the callers pass it on, over `transport`: GraphQL first under `graphql`, REST first under `rest`. */
function ghOver(transport, g) {
  const quiet = process.stderr.write;
  return (/** @type {string[]} */ args, /** @type {string | undefined} */ input, opts = {}) => {
    process.stderr.write = () => true;
    try {
      return ghRun(args, { ...opts, input, run: /** @type {any} */ (g.run), env: { ...process.env, RT_CODE_HOST_TRANSPORT: transport }, sleep: () => {}, onLimit: () => null, limitDir: null, waits: [] });
    } finally {
      process.stderr.write = quiet;
    }
  };
}

// protects: [2293-3726e0] a reader whose REST form drops, adds or reorders a car past the first page, or misreads a parent
test('[2293-3726e0] the reader returns the same 120 sub-issues and the same parent from GraphQL and from REST', () => {
  const fields = ['number', 'title', 'state', 'body', 'createdAt', 'updatedAt', 'id', 'repository { nameWithOwner }', STATUS_ITEMS];
  const own = ['title', 'body', 'createdAt', 'id'];
  const over = (transport) => {
    const g = github();
    const gh = ghOver(transport, g);
    return { read: subIssuesOf(TRAIN, fields, { own, gh }), parents: [parentOf(1001, { gh }), parentOf(TRAIN, { gh })], graphql: g.asked.length };
  };
  const graphql = over('graphql');
  const rest = over('rest');
  assert.equal(graphql.read.nodes.length, 120);
  assert.equal(graphql.graphql, 4, 'two pages and two parents over GraphQL');
  assert.deepEqual(rest.read, graphql.read);
  assert.deepEqual(rest.parents, [TRAIN, null]);
  assert.deepEqual(rest.parents, graphql.parents);
  assert.equal(rest.graphql, 0);

  const refused = github({ limited: true });
  assert.deepEqual(subIssuesOf(TRAIN, fields, { own, gh: ghOver('graphql-then-rest', refused) }), graphql.read, 'GraphQL refused: its REST form answers');
  assert.equal(refused.asked.length, 1);
  assert.throws(() => subIssuesOf(9, ['number'], { gh: ghOver('rest', github()) }), /unexpected gh api repos\/.*\/issues\/9/, 'an issue GitHub does not have is unread, never an empty list');
});

// protects: [2293-49d1f7] the dispatcher's tick, the gate's settings, Train Guard and the status comment spending GraphQL under rest
test('[2293-49d1f7] under rest the signal, settings, Train Guard and the status comment read a train\'s cars with no GraphQL call', () => {
  const both = (read) => {
    const g = { graphql: github(), rest: github() };
    return { graphql: read(ghOver('graphql', g.graphql)), rest: read(ghOver('rest', g.rest)), asked: g.rest.asked };
  };
  const reads = {
    tails: (gh) => readTails(TRAIN, { gh }),
    signal: (gh) => signalTrain(TRAIN, { gh, on: false }),
    boardSettings: (gh) => trainAndCars(TRAIN, { gh, on: true }),
    journalSettings: (gh) => trainAndCars(TRAIN, { gh, on: false, statuses: (ns) => new Map(ns.map((n) => [n, { status: 'Todo' }])) }),
    guard: (gh) => guardTrain(TRAIN, { gh }),
    status: (gh) => subIssues(TRAIN, { gh }),
  };
  for (const [name, read] of Object.entries(reads)) {
    const r = both(read);
    assert.deepEqual(r.rest, r.graphql, name);
    assert.deepEqual(r.asked, [], `${name}: no GraphQL call`);
  }
  assert.equal(both(reads.tails).rest.length, 120);
  assert.deepEqual(both(reads.boardSettings).rest.cars.slice(0, 2).map((c) => c.status), [null, 'In Progress'], "the board's Status over REST");

  const board = both((gh) => signalTrain(TRAIN, { gh, on: true }));
  assert.deepEqual(board.rest, board.graphql, 'with a board, the same train');
  assert.equal(board.rest.subIssues.nodes.length, 120);
  assert.deepEqual(board.asked.map((q) => /\{ issue\(number: \d+\) \{ (\w+)/.exec(q)?.[1]), ['projectItems'], "with a board only its item, whose Status's time REST lacks, is GraphQL's");
});

// protects: [2293-25b524] the discovery's title search spending GraphQL on every tick, or a train missed in a REST answer GitHub marked incomplete
test('[2293-25b524] under rest the discovery finds the same trains as over GraphQL, and an incomplete search is unreadable', () => {
  const find = (transport, g = github()) => {
    const d = discovery(ghOver(transport, g), { board: null, read: () => [{ train_issue: 610, state: 'running', kind: null, short_name: null, version: '0.9.1', state_at: null }], journal: true, valuesOf: () => ({}), title: 'Autopilot', size: 50 });
    return { rows: [...d.rows.values()], titled: [...d.titled.values()], full: d.full, graphql: g.asked.length };
  };
  const graphql = find('graphql');
  const rest = find('rest');
  assert.deepEqual(graphql.titled.map((t) => t.number), [611, 612]);
  assert.equal(graphql.rows[0].open, true);
  assert.deepEqual({ ...rest, graphql: 0 }, { ...graphql, graphql: 0 });
  assert.equal(rest.graphql, 0);
  assert.deepEqual(find('graphql-then-rest', github({ limited: true })).titled, graphql.titled, 'GraphQL refused: REST finds them');
  assert.throws(() => find('rest', github({ incomplete: true })), /answered incomplete: a train may be past it/);
  assert.throws(() => find('rest', github({ count: 1500 })), /read only in part \(2 of 1500\)/, 'a count the pages did not reach');
});
