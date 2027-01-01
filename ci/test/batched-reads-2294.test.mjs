import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ghRun } from '../../lib/code-host/github/gh/run.mjs';
import { partly, prFields, readBatch } from '../../lib/code-host/github/batch.mjs';
import { prFiles } from '../../quality/project-fields.mjs';
import { authorityEdit, bodiesAt, goEdit, readIssues } from '../../train/signal.mjs';
import { ghVia } from '../../train/plan-check.mjs';

const LIMIT = 'GraphQL: was submitted too quickly. You have exceeded a secondary rate limit.';
const at = (i) => `2026-12-${String(1 + (i % 28)).padStart(2, '0')}T${String(i % 24).padStart(2, '0')}:00:00Z`;
const ISSUES = Array.from({ length: 60 }, (_, i) => ({
  number: 3001 + i,
  title: `car ${i}`,
  state: i % 3 ? 'open' : 'closed',
  body: i % 7 ? `body ${i}` : null,
  updated_at: at(i),
  milestone: i % 4 ? { title: `Phase ${i % 4}` } : null,
  labels: Array.from({ length: i === 5 ? 33 : i % 3 }, (_, k) => ({ name: `label ${k}` })),
}));
const PRS = Array.from({ length: 60 }, (_, i) => {
  const files = Array.from({ length: i === 7 ? 130 : 1 + (i % 4) }, (_, k) => ({ filename: `src/f${k}.mjs`, status: ['added', 'modified', 'removed', 'renamed'][k % 4], additions: k + i, deletions: k }));
  const merged = i % 3 === 0;
  return { number: 4001 + i, state: i % 3 === 1 ? 'open' : 'closed', merged, merged_at: merged ? at(i + 1) : null, created_at: at(i), base: { ref: i % 2 ? 'train/0.9.0' : 'main' }, files, shas: Array.from({ length: i === 9 ? 120 : 2 }, (_, k) => `${String(i).padStart(2, '0')}${'a'.repeat(36)}${String(k).padStart(2, '0')}`) };
});
const issueOf = new Map(ISSUES.map((r) => [r.number, r]));
const prOf = new Map(PRS.map((p) => [p.number, p]));

/** GraphQL's own answer for one alias, the test's model of GitHub. */
const graphIssue = (r) => ({ number: r.number, title: r.title, state: r.state.toUpperCase(), body: r.body ?? '', updatedAt: r.updated_at, milestone: r.milestone ? { title: r.milestone.title } : null, labels: { nodes: r.labels.slice(0, 30).map((l) => ({ name: l.name })) } });
const CHANGE = { added: 'ADDED', modified: 'MODIFIED', removed: 'DELETED', renamed: 'RENAMED' };
const graphPr = (p, text) => ({
  number: p.number,
  state: p.merged ? 'MERGED' : p.state.toUpperCase(),
  createdAt: p.created_at,
  mergedAt: p.merged_at,
  merged: p.merged,
  baseRefName: p.base.ref,
  files: { totalCount: p.files.length, nodes: p.files.slice(0, 100).map((f) => (text.includes('changeType') ? { path: f.filename, changeType: CHANGE[f.status] } : { path: f.filename, additions: f.additions, deletions: f.deletions })) },
  commits: { totalCount: p.shas.length, nodes: p.shas.slice(0, 100).map((oid) => ({ commit: { oid } })) },
});
/** The text inside the braces that open at `from`. */
function braced(text, from) {
  let depth = 0;
  for (let i = from; i < text.length; i += 1) {
    depth += text[i] === '{' ? 1 : text[i] === '}' ? -1 : 0;
    if (depth === 0) return text.slice(from + 1, i).trim();
  }
  throw new Error('unbalanced');
}
/** The keys of `node` a selection names at its top level. */
function only(node, text) {
  let top = text.replace(/\([^)]*\)/g, '');
  for (let was = ''; was !== top; ) [was, top] = [top, top.replace(/\{[^{}]*\}/g, '')];
  return Object.fromEntries(top.split(/\s+/).filter(Boolean).map((k) => [k, node[k]]));
}
const fragment = (body, type) => (body.includes(`... on ${type} {`) ? braced(body, body.indexOf(`... on ${type} {`) + `... on ${type} `.length) : null);

/** Each kind's selection of an issue and of a pull request: undefined where GraphQL resolves no node, null for no fragment. */
const SELECTS = {
  issue: (body) => ({ issue: body, pr: undefined }),
  pullRequest: (body) => ({ issue: undefined, pr: body }),
  issueOrPullRequest: (body) => ({ issue: fragment(body, 'Issue'), pr: fragment(body, 'PullRequest') }),
};
function nodeOf(kind, n, body) {
  const { issue, pr } = SELECTS[kind](body);
  const text = issueOf.has(n) ? issue : pr;
  if (text === undefined) return null;
  if (text === null) return {};
  return only(issueOf.has(n) ? graphIssue(issueOf.get(n)) : graphPr(prOf.get(n), text), text);
}

/** gh's answer: a number GitHub does not have is null, and gh fails with the rest of the answer on its stdout. */
function graphql(query) {
  const repository = {};
  const missing = [];
  for (const m of query.matchAll(/(\w+): (issue|pullRequest|issueOrPullRequest)\(number: (\d+)\) \{/g)) {
    const known = issueOf.has(Number(m[3])) || prOf.has(Number(m[3]));
    repository[m[1]] = known ? nodeOf(m[2], Number(m[3]), braced(query, m.index + m[0].length - 1)) : null;
    if (!repository[m[1]]) missing.push(m[1]);
  }
  if (!missing.length) return { data: { repository } };
  throw Object.assign(new Error('gh: GraphQL: Could not resolve'), { stdout: JSON.stringify({ data: { repository }, errors: missing.map((alias) => ({ type: 'NOT_FOUND', path: ['repository', alias] })) }), stderr: `GraphQL: Could not resolve to a node (${missing.join(', ')})` });
}

function rest(path) {
  const issue = /\/issues\/(\d+)$/.exec(path);
  if (issue && issueOf.has(Number(issue[1]))) return { ...issueOf.get(Number(issue[1])), node_id: 'I_x' };
  if (issue && prOf.has(Number(issue[1]))) {
    const p = prOf.get(Number(issue[1]));
    return { number: p.number, title: 'a PR', state: p.state, labels: [], pull_request: { merged_at: p.merged_at } };
  }
  const pull = /\/pulls\/(\d+)(?:\/(files|commits)\?per_page=100)?$/.exec(path);
  const p = pull && prOf.get(Number(pull[1]));
  if (p && !pull[2]) return { number: p.number, state: p.state, merged: p.merged, merged_at: p.merged_at, created_at: p.created_at, base: p.base, changed_files: p.files.length, commits: p.shas.length };
  if (p && pull[2] === 'files') return p.files.slice(0, 100);
  if (p && pull[2] === 'commits') return p.shas.slice(0, 100).map((sha) => ({ sha, commit: { message: 'x' } }));
  throw Object.assign(new Error(`gh: Not Found (HTTP 404) ${path}`), { stderr: 'gh: Not Found (HTTP 404)' });
}

/** GitHub both ways, GraphQL refused where `limited`; the GraphQL queries and the REST paths kept, and the requests in flight counted. */
function github({ limited = false } = {}) {
  const g = { queries: [], paths: [], flight: 0, peak: 0 };
  g.run = (_, argv) => {
    g.flight += 1;
    g.peak = Math.max(g.peak, g.flight);
    try {
      if (argv[1] !== 'graphql') return JSON.stringify(rest((g.paths.push(argv[1]), argv[1])));
      g.queries.push(argv[3]);
      if (limited) throw Object.assign(new Error(`Command failed: ${LIMIT}`), { stderr: LIMIT });
      return JSON.stringify(graphql(argv[3].slice('query='.length)));
    } finally {
      g.flight -= 1;
    }
  };
  return g;
}

function ghOver(transport, g, said = []) {
  return (args, input, opts = {}) => {
    const quiet = process.stderr.write;
    process.stderr.write = (line) => (said.push(String(line)), true);
    try {
      return ghRun(args, { ...opts, input, run: g.run, env: { ...process.env, RT_CODE_HOST_TRANSPORT: transport }, sleep: () => {}, onLimit: () => null, limitDir: null, waits: [] });
    } finally {
      process.stderr.write = quiet;
    }
  };
}

const NUMBERS = [...ISSUES, ...PRS].map((x) => x.number);
const MERGED = PRS.filter((p) => p.merged).map((p) => p.number);
const SELECTION = [
  `t: issue(number: ${ISSUES[1].number}) { milestone { title } }`,
  ...NUMBERS.map((n) => `c${n}: issueOrPullRequest(number: ${n}) { ... on Issue { number title state body updatedAt milestone { title } labels(first: 30) { nodes { name } } } }`),
  ...NUMBERS.map((n) => `i${n}: issueOrPullRequest(number: ${n}) { ... on Issue { number state } ... on PullRequest { number state } }`),
  prFields(PRS.map((p) => p.number)),
  ...PRS.map((p) => `p${p.number}: pullRequest(number: ${p.number}) { merged mergedAt baseRefName files(first: 100) { totalCount nodes { path changeType } } }`),
].join(' ');

// protects: [2294-cba17e] a REST form of the batched reads that drops, adds or misreads a field GraphQL gives, on an issue or a pull request
test('[2294-cba17e] both forms return the same fields for 60 issues and 60 pull requests', () => {
  const over = (transport) => {
    const g = github();
    const gh = ghOver(transport, g);
    return { batch: readBatch(SELECTION, { gh }), issues: readIssues(NUMBERS, { gh, board: null, read: () => [] }), files: prFiles(MERGED, { gh }), g };
  };
  const graph = over('graphql');
  const restOne = over('rest');
  assert.equal(Object.keys(graph.batch.data.repository).length, 1 + 120 + 120 + 60 + 60);
  assert.equal(graph.batch.data.repository[`c${ISSUES[5].number}`].labels.nodes.length, 30);
  assert.equal(graph.batch.data.repository[`pr${PRS[7].number}`].files.nodes.length, 100);
  assert.deepEqual(graph.batch.data.repository[`c${PRS[0].number}`], {}, "a pull request's number has no Issue fields");
  assert.deepEqual(restOne.batch, graph.batch);
  assert.deepEqual(restOne.issues, graph.issues);
  assert.equal(Object.values(graph.issues).filter((x) => x.open).length, 40 + 20);
  assert.deepEqual(restOne.files, graph.files);
  assert.equal(graph.files.length, MERGED.reduce((sum, n) => sum + Math.min(prOf.get(n).files.length, 100), 0));
  assert.deepEqual(restOne.g.queries, [], 'under rest, no GraphQL call');

  const refused = github({ limited: true });
  assert.deepEqual(readBatch(SELECTION, { gh: ghOver('graphql-then-rest', refused) }), graph.batch, 'GraphQL refused: its REST form answers');
  assert.equal(refused.queries.length, 1);
});

// protects: [2294-13a2b7] a REST form that sends its per-number reads at once and trips the secondary limit itself, or hides what it cost
test('[2294-13a2b7] the REST form runs one request at a time and says how many it made', () => {
  const g = github();
  const said = [];
  readBatch(SELECTION, { gh: ghOver('rest', g, said) });
  assert.equal(g.peak, 1, 'never more than one request in flight');
  const pulls = PRS.length * 3 + PRS.length * 2;
  const issues = 1 + NUMBERS.length * 2 + PRS.length;
  assert.equal(g.paths.length, pulls + issues);
  assert.deepEqual(said.filter((l) => l.includes('read over REST')), [`== gh: ${1 + 120 + 120 + 60 + 60} issues and pull requests read over REST in ${g.paths.length} calls, one at a time\n`]);
});

// protects: [2294] the go, Authority or a car's body at the go read off REST's current body, or a selection REST lacks answered in part
test('[2294] the approval history and a selection REST lacks stay GraphQL\'s: refused, they throw and never turn to REST', () => {
  for (const transport of ['rest', 'graphql-then-rest']) {
    const g = github({ limited: true });
    const gh = ghOver(transport, g);
    assert.throws(() => bodiesAt([ISSUES[0].number], at(40), { gh }), /secondary rate limit/, `${transport}: a car's body at the go`);
    assert.throws(() => goEdit(2298, { gh, known: 'UCE_1', grant: 'digest abc at 2026-12-20T00:00:00Z by owner' }), /secondary rate limit/, `${transport}: the go, a recorded grant's too`);
    assert.throws(() => authorityEdit(2298, { gh, known: 'UCE_2' }), /secondary rate limit/, `${transport}: Authority`);
    assert.throws(() => readIssues([ISSUES[0].number], { gh, board: 'PVT_board', read: () => [] }), /secondary rate limit/, `${transport}: a board's values`);
    assert.deepEqual(g.paths, [], `${transport}: no REST read stands in for them`);
  }
  const g = github();
  assert.deepEqual(partly(() => readBatch(`x: issue(number: ${PRS[0].number}) { number }`, { gh: ghOver('rest', g) })).data.repository, { x: null }, "an issue's number that is a pull request's: REST declines and GraphQL answers");
  assert.equal(g.queries.length, 1);
});

// protects: [2294-cba17e] the dispatcher's start, whose gh is ghVia, reading the make-up's cars by GraphQL alone
test("[2294-cba17e] the dispatcher's gh passes the batched read's REST form on", () => {
  const g = github();
  const run = (_, argv) => {
    try {
      return { status: 0, stdout: g.run('gh', argv) };
    } catch (error) {
      return { status: 1, stderr: error.stderr };
    }
  };
  const was = process.env.RT_CODE_HOST_TRANSPORT;
  const quiet = process.stderr.write;
  process.env.RT_CODE_HOST_TRANSPORT = 'rest';
  process.stderr.write = () => true;
  try {
    const selection = ISSUES.slice(0, 3).map((r) => `c${r.number}: issueOrPullRequest(number: ${r.number}) { ... on Issue { number title state } }`).join(' ');
    assert.deepEqual(readBatch(selection, { gh: ghVia('gh', run, []) }).data.repository[`c${ISSUES[1].number}`], { number: ISSUES[1].number, title: ISSUES[1].title, state: 'OPEN' });
  } finally {
    process.stderr.write = quiet;
    if (was === undefined) delete process.env.RT_CODE_HOST_TRANSPORT;
    else process.env.RT_CODE_HOST_TRANSPORT = was;
  }
  assert.deepEqual(g.queries, [], 'no GraphQL call');
  assert.equal(g.paths.length, 3);
});

// protects: [2294-cba17e] a REST read that loses every other number of its query to one GitHub does not have
test('[2294-cba17e] a number GitHub does not have fails both forms alike, the others on the answer gh leaves', () => {
  const selection = `${prFields([PRS[0].number, 4999, PRS[1].number])} c3999: issueOrPullRequest(number: 3999) { ... on Issue { number } }`;
  const left = (transport) => {
    const g = github();
    const error = (() => {
      try {
        readBatch(selection, { gh: ghOver(transport, g) });
      } catch (e) {
        return e;
      }
      return assert.fail('a missing number reads');
    })();
    return { data: JSON.parse(error.stdout).data, queries: g.queries.length };
  };
  const graph = left('graphql');
  const restOne = left('rest');
  assert.deepEqual(restOne.data, graph.data);
  assert.equal(restOne.data.repository.pr4999, null);
  assert.equal(restOne.data.repository[`pr${PRS[1].number}`].number, PRS[1].number);
  assert.equal(restOne.queries, 0);
});
