import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { github } from '../ci-status.mjs';
import { fakeCi, fakeHost } from '../../lib/code-host/fake.mjs';
import { githubCi } from '../../lib/code-host/github/ci.mjs';
import { githubHost } from '../../lib/code-host/github/pr.mjs';
import { FIELDS, OPS } from '../../lib/code-host/port.mjs';
import { issueOfTitle } from '../../lib/car-issue.mjs';
import { PR_HEAD_FIELDS } from '../../train/queue-notes.mjs';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const FILES_JQ = '.[] | .filename, (.previous_filename // empty)';
const REPO = '{owner}/{repo}';

const world = (fail = {}) => ({
  prs: [
    { number: 7, head: A, state: 'OPEN', title: 'The port (#1997)', branch: 'feat/1997-code-host-port', base: 'train/0.8.1', files: [{ path: 'lib/a.mjs' }, { path: 'lib/b.mjs', previous: 'lib/old-b.mjs' }] },
    { number: 8, head: B, state: 'OPEN', title: 'A car named in its title alone (#31)', branch: 'renamed-by-hand' },
    { number: 9, head: C, state: 'MERGED', title: 'Done (#30)', branch: 'feat/30-done', mergeCommit: C },
  ],
  checks: { [A]: [{ name: 'test', state: 'passed' }, { name: 'lint', state: 'failed' }] },
  releases: [{ tag: 'v0.7.1', draft: false }, { tag: 'v0.7.2', draft: true }],
  fail,
});

const RUN = { passed: ['completed', 'success'], failed: ['completed', 'failure'], pending: ['in_progress', null] };
const unknown = (args) => new Error(`the simulated gh does not know: gh ${args.join(' ')}`);
const timedOut = (what) => Object.assign(new Error(`${what} did not finish within 180 s and was stopped`), { timedOut: true });

function simulated(w) {
  const state = structuredClone(w);
  const pr = (n) => {
    const found = state.prs.find((p) => p.number === Number(n));
    if (!found) throw new Error(`GraphQL: Could not resolve to a PullRequest with the number of ${n}.`);
    return found;
  };
  const page = (key, items, extra = {}) => JSON.stringify({ ...extra, [key]: items, total_count: items.length });
  const jq = { '.headRefOid': (p) => p.head, '.state': (p) => p.state, '.title': (p) => p.title, '.headRefName': (p) => p.branch, '.baseRefName': (p) => p.base, '.mergeCommit.oid': (p) => p.mergeCommit ?? 'null' };
  const field = (args) => {
    if (state.fail.field === 'error') throw new Error('HTTP 502: Bad Gateway');
    return `${jq[args[6]](pr(args[2]))}\n`;
  };
  const merge = ([, , n, , , head]) => {
    if (state.fail.merge === 'timeout') throw timedOut('gh pr merge');
    if (state.fail.merge === 'error') throw new Error('GraphQL: Base branch was modified. Review and try the merge again.');
    if (pr(n).head !== head) throw new Error('GraphQL: Head branch was modified. Review and try the merge again.');
    Object.assign(pr(n), { state: 'MERGED', mergeCommit: 'd'.repeat(40) });
    return '';
  };
  const PR = {
    view: (args) => (args[5] === '--jq' ? field(args) : JSON.stringify({ headRefName: pr(args[2]).branch, headRefOid: pr(args[2]).head, title: pr(args[2]).title })),
    list: () => JSON.stringify(state.prs.filter((p) => p.state === 'OPEN').map((p) => ({ number: p.number, title: p.title, headRefName: p.branch }))),
    edit: (args) => {
      pr(args[2]).title = args[4];
      return '';
    },
    merge,
  };
  const run = (sha) => (c, i) => ({ name: c.name, head_sha: sha, status: RUN[c.state][0], conclusion: RUN[c.state][1], html_url: '', id: i + 1, check_suite: { id: 100 + i }, app: { slug: 'ci' } });
  const API = [
    [/pulls\/(\d+)\/files/, (m) => (pr(m[1]).files ?? []).flatMap((f) => [f.path, ...(f.previous ? [f.previous] : [])]).map((l) => `${l}\n`).join('')],
    [/commits\/(\w+)\/status/, (m) => page('statuses', [], { sha: m[1] })],
    [/commits\/(\w+)\/check-runs/, (m) => page('check_runs', (state.checks[m[1]] ?? []).map(run(m[1])))],
    [/actions\/runs\?head_sha=/, () => page('workflow_runs', [])],
  ];
  const api = (args) => {
    const url = args.find((x) => x.startsWith('repos/'));
    const route = API.map(([re, fn]) => [re.exec(url), fn]).find(([m]) => m);
    if (!route) throw unknown(args);
    return route[1](route[0]);
  };
  const sh = (cmd, args) => {
    assert.equal(cmd, 'gh');
    const handler = args[0] === 'api' ? api : args[0] === 'pr' && PR[args[1]];
    if (!handler) throw unknown(args);
    return handler(args);
  };
  const gh = (args) => {
    if (args[0] !== 'release' || args[1] !== 'list') throw unknown(args);
    if (state.fail.releases === 'error') return { status: 1, stdout: '', stderr: 'HTTP 502: Bad Gateway\nmore' };
    return { status: 0, stdout: JSON.stringify(state.releases.map((r) => ({ tagName: r.tag, isDraft: r.draft }))), stderr: '' };
  };
  return { sh, gh };
}

const HOSTS = [
  ['GitHub', (w) => githubHost(simulated(w)), (w) => githubCi(simulated(w))],
  ['the fake host', (w) => fakeHost(w), (w) => fakeCi(w)],
];

const value = (result) => {
  assert.equal(result.ok, true, result.ok ? '' : `${result.op} refused: ${result.reason}`);
  return result.value;
};

for (const [label, make, makeCi] of HOSTS) {
  test(`[1997-8a525d] ${label}: every operation of the port is there, and a pull request reads field by field and in one view`, () => {
    const host = make(world());
    assert.deepEqual(OPS.filter((op) => typeof host[op] !== 'function'), []);
    assert.deepEqual(Object.fromEntries(FIELDS.filter((f) => f !== 'mergeCommit').map((f) => [f, value(host.field(7, f))])), { head: A, state: 'OPEN', title: 'The port (#1997)', branch: 'feat/1997-code-host-port', base: 'train/0.8.1' });
    assert.deepEqual(value(host.view(7)), { head: A, branch: 'feat/1997-code-host-port', title: 'The port (#1997)' });
    assert.equal(value(host.field(9, 'mergeCommit')), C);
    const missing = host.field(404, 'head');
    assert.equal(missing.ok, false);
    assert.equal(missing.op, 'field');
    assert.equal(host.field(7, 'body').ok, false);
  });

  test(`[1997-8a525d] ${label}: the open pull requests carry their titles, so a car named in its title alone is found`, () => {
    const open = value(make(world()).openPrs());
    assert.deepEqual(open, [
      { number: 7, title: 'The port (#1997)', branch: 'feat/1997-code-host-port' },
      { number: 8, title: 'A car named in its title alone (#31)', branch: 'renamed-by-hand' },
    ]);
    assert.deepEqual(open.filter((p) => issueOfTitle(p.title) === 31).map((p) => p.number), [8]);
  });

  test(`[1997-8a525d] ${label}: a pull request's files carry a rename's old path, and a title set reads back`, () => {
    const host = make(world());
    assert.deepEqual(value(host.files(7)), ['lib/a.mjs', 'lib/b.mjs', 'lib/old-b.mjs']);
    assert.deepEqual(value(host.files(8)), []);
    assert.equal(value(host.setTitle(7, 'v0.8.0: The port (#1997)')), null);
    assert.equal(value(host.field(7, 'title')), 'v0.8.0: The port (#1997)');
  });

  test(`[1997-8a525d] ${label}: a merge lands only at the exact head, and then reads MERGED with its merge commit`, () => {
    const host = make(world());
    const stale = host.merge(7, B);
    assert.equal(stale.ok, false);
    assert.deepEqual([stale.op, stale.timedOut, stale.indeterminate], ['merge', false, true]);
    assert.equal(value(host.field(7, 'state')), 'OPEN');
    assert.equal(value(host.merge(7, A)), null);
    assert.equal(value(host.field(7, 'state')), 'MERGED');
    assert.match(value(host.field(7, 'mergeCommit')), /^[0-9a-f]{40}$/);
    assert.deepEqual(value(host.openPrs()).map((p) => p.number), [8]);
  });

  test(`[1997-8a525d] ${label}: a timed-out merge says so, and the pull request still reads OPEN after it`, () => {
    const host = make(world({ merge: 'timeout' }));
    const merge = host.merge(7, A);
    assert.equal(merge.ok, false);
    assert.deepEqual([merge.timedOut, merge.indeterminate], [true, true]);
    assert.equal(merge.cause?.timedOut, true);
    assert.equal(value(host.field(7, 'state')), 'OPEN');
  });

  test(`[1997-8a525d] ${label}: a failed merge whose state cannot be read is two refusals, neither thrown`, () => {
    const host = make(world({ merge: 'error', field: 'error' }));
    const merge = host.merge(7, A);
    assert.deepEqual([merge.ok, merge.timedOut, merge.indeterminate], [false, false, true]);
    assert.ok(merge.cause instanceof Error);
    const state = host.field(7, 'state');
    assert.deepEqual([state.ok, state.op, state.indeterminate], [false, 'field', false]);
  });

  test(`[1997-8a525d] ${label}: the checks at a commit, and the releases with draft apart from published`, () => {
    const ci = makeCi(world());
    assert.deepEqual(value(ci.checks(A)).map((c) => [c.name, c.sha, c.state]), [['test', A, 'passed'], ['lint', A, 'failed']]);
    assert.deepEqual(value(ci.checks(B)), []);
    assert.deepEqual(value(make(world()).releases('example-owner/example-repo')), [{ tag: 'v0.7.1', draft: false }, { tag: 'v0.7.2', draft: true }]);
    const down = make(world({ releases: 'error' })).releases('example-owner/example-repo');
    assert.deepEqual([down.ok, down.op], [false, 'releases']);
  });
}

function recorder(answers) {
  const argv = [];
  const sh = (...call) => {
    argv.push(call);
    return answers[`${call[1][0]} ${call[1][1]}`] ?? '';
  };
  const gh = (args) => {
    argv.push(['gh', args]);
    return { status: 0, stdout: '[]', stderr: '' };
  };
  return { argv, host: githubHost({ sh, gh }) };
}

test("[1997-ada2f1] each operation's gh argv is the call the queue makes today, through the injected runner alone", () => {
  const { argv, host } = recorder({ 'pr view': '{}', 'pr list': '[]' });
  for (const f of FIELDS) host.field(631, f);
  host.view(631);
  host.openPrs();
  host.files(631);
  host.setTitle(631, 'v0.8.0: a car (#631)');
  host.merge(631, A);
  host.releases('example-owner/example-repo');
  const view = (json, jq) => ['gh', ['pr', 'view', '631', '--json', json, '--jq', jq]];
  assert.deepEqual(argv, [
    view('headRefOid', '.headRefOid'),
    view('state', '.state'),
    view('title', '.title'),
    view('headRefName', '.headRefName'),
    view('baseRefName', '.baseRefName'),
    view('mergeCommit', '.mergeCommit.oid'),
    ['gh', ['pr', 'view', '631', '--json', PR_HEAD_FIELDS]],
    ['gh', ['pr', 'list', '--state', 'open', '--limit', '200', '--json', 'number,title,headRefName,isCrossRepository']],
    ['gh', ['api', '--paginate', `repos/${REPO}/pulls/631/files?per_page=100`, '--jq', FILES_JQ]],
    ['gh', ['pr', 'edit', '631', '--title', 'v0.8.0: a car (#631)']],
    ['gh', ['pr', 'merge', '631', '--merge', '--match-head-commit', A]],
    ['gh', ['release', 'list', '--repo', 'example-owner/example-repo', '--json', 'tagName,isDraft', '--limit', '1000']],
  ]);
});

test('[1997-ada2f1] the checks at a commit are the calls ci-status.mjs makes for the queue, word for word', () => {
  const answer = (args) => (/check-runs/.test(args[1]) ? { check_runs: [], total_count: 0 } : /actions\/runs/.test(args[1]) ? { workflow_runs: [], total_count: 0 } : { sha: A, statuses: [], total_count: 0 });
  const today = [];
  github(A, { gh: (args) => (today.push(['gh', args]), answer(args)), repo: REPO });
  const argv = [];
  value(githubCi({ sh: (...call) => (argv.push(call), JSON.stringify(answer(call[1]))) }).checks(A));
  assert.deepEqual(argv, today);
  assert.deepEqual(argv.map((c) => c[1][1]), [`repos/${REPO}/commits/${A}/status?per_page=100&page=1`, `repos/${REPO}/actions/runs?head_sha=${A}&per_page=100&page=1`, `repos/${REPO}/commits/${A}/check-runs?filter=all&per_page=100&page=1`]);
});

test("[1997-ada2f1] a runner's failure comes back as a refusal holding it whole, never a raw gh string", () => {
  const thrown = timedOut('gh pr merge');
  const host = githubHost({ sh: () => { throw thrown; }, gh: () => ({ status: 1, stdout: '', stderr: 'HTTP 403: Forbidden\nmore' }) });
  const merge = host.merge(631, A);
  assert.deepEqual([merge.ok, merge.op, merge.reason, merge.timedOut, merge.indeterminate], [false, 'merge', thrown.message, true, true]);
  assert.equal(merge.cause, thrown);
  assert.equal(host.releases('example-owner/example-repo').reason, 'gh release list failed: HTTP 403: Forbidden');
  const garbled = githubHost({ sh: () => 'not json' }).view(631);
  assert.deepEqual([garbled.ok, garbled.op, garbled.indeterminate], [false, 'view', false]);
});
