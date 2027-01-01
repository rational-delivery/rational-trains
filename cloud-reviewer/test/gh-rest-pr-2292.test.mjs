import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { githubCi } from '../../lib/code-host/github/ci.mjs';
import { githubHost } from '../../lib/code-host/github/pr.mjs';
import { ghText } from '../../lib/code-host/github/gh/run.mjs';
import { restFallback } from '../../lib/code-host/github/gh/twins.mjs';
import { workflowsRead } from '../../lib/code-host/github/gh/twins/pr.mjs';
import { liveSh, mergeOrRead } from '../../train/release-queue.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const AT = '2026-12-20T10:00:00Z';
const LATER = '2026-12-20T11:00:00Z';
const [HEAD, BASE, MERGE, TEST_MERGE] = ['a', 'b', 'c', 'd'].map((c) => c.repeat(40));
const limit = () => Object.assign(new Error('Command failed'), { stderr: 'GraphQL: API rate limit already exceeded for user ID 1.' });
const http = (status) => Object.assign(new Error('Command failed'), { stderr: `gh: HTTP ${status} (https://api.github.com/)` });
const url = (n) => `https://github.com/o/r/pull/${n}`;

const OWN = { full_name: 'o/r' };

/** A pull request as REST gives it. @param {number} number @param {Record<string, unknown>} [over] */
const pull = (number, over = {}) => ({
  ...{ number, title: `Car ${number}`, body: null, state: 'open', draft: false, merged_at: null, merge_commit_sha: TEST_MERGE, mergeable_state: 'clean', labels: [] },
  ...{ html_url: url(number), created_at: AT, updated_at: AT, closed_at: null, head: { ref: `feat/${number}-x`, sha: HEAD, repo: OWN }, base: { ref: 'main', sha: BASE, repo: OWN } },
  ...over,
});
// Newest first, as GitHub lists them by creation.
const PRS = [
  pull(14, { labels: [{ node_id: 'LA_1', name: 'P2', description: null, color: 'FBCA04' }] }),
  pull(13, { state: 'closed', merged_at: LATER, closed_at: LATER, updated_at: LATER, merge_commit_sha: MERGE, head: { ref: 'feat/12-x', sha: HEAD }, body: 'merged' }),
  pull(12, { state: 'closed', closed_at: LATER, updated_at: LATER }),
  pull(11, { draft: true, base: { ref: 'train/0.8.8', sha: BASE, repo: OWN } }),
];
const FILES = [
  { filename: 'lib/a.mjs', additions: 3, deletions: 1, status: 'modified' },
  { filename: 'lib/b.mjs', additions: 0, deletions: 9, status: 'removed' },
  { filename: 'lib/c.mjs', previous_filename: 'lib/old.mjs', additions: 0, deletions: 0, status: 'renamed' },
];

const b64 = (text) => Buffer.from(text).toString('base64').replace(/(.{60})/g, '$1\n');
const YAML = { 'ci.yml': 'name: ci\non:\n  pull_request:\n    paths: [lib/**]\njobs: {}\n', 'docs.yml': "on:\n  push:\n    branches: ['main']\n" };
/** The commit's tree as the git trees API lists it, folder by folder, and its files' blobs. @param {Record<string, string | Buffer>} files */
function treeOf(files = YAML, { workflows = true } = {}) {
  const blobs = Object.fromEntries(Object.entries(files).map(([name, text], i) => [`blob${i}`, { encoding: 'base64', content: b64(text), size: text.length }]));
  const entries = Object.keys(files).map((name, i) => ({ path: name, mode: '100644', type: 'blob', sha: `blob${i}`, size: blobs[`blob${i}`].size }));
  const trees = {
    [HEAD]: { truncated: false, tree: [{ path: '.github', type: 'tree', sha: 'dotgithub' }, { path: 'lib', type: 'tree', sha: 'lib' }] },
    dotgithub: { truncated: false, tree: [{ path: 'CODEOWNERS', type: 'blob', sha: 'owners', size: 3 }, ...(workflows ? [{ path: 'workflows', type: 'tree', sha: 'workflows' }] : [])] },
    workflows: { truncated: false, tree: [...entries, { path: 'scripts', type: 'tree', sha: 'scripts' }] },
  };
  return { trees, blobs };
}
/** What GitHub's GraphQL answers the registration's read of the same files: null text for a binary one. @param {Record<string, string | Buffer>} files */
const graphqlOf = (files = YAML, { workflows = true } = {}) => ({
  data: { repository: { object: workflows ? { entries: [...Object.entries(files).map(([name, text]) => ({ name, path: `.github/workflows/${name}`, type: 'blob', object: { text: Buffer.isBuffer(text) ? null : text } })), { name: 'scripts', path: '.github/workflows/scripts', type: 'tree', object: {} }] } : null } },
});

/**
 * GitHub whose GraphQL is refused (or answered by `graphql`), whose REST lists, reads and writes pull requests, the commit's
 * tree and its workflows' runs; `fail` refuses a request, or answers it with an error after it landed.
 * @param {{ graphql?: ((argv: string[]) => string) | null, prs?: any[], files?: Record<string, string | Buffer>, workflows?: boolean, runs?: any[], fail?: (method: string, at: string) => { error: Error, lands?: boolean } | null }} [o]
 */
function github({ graphql = null, prs = PRS, files = YAML, workflows = true, runs = [], fail = () => null } = {}) {
  const s = { calls: /** @type {string[][]} */ ([]), writes: /** @type {any[][]} */ ([]), prs: structuredClone(prs) };
  const { trees, blobs } = treeOf(files, { workflows });
  const listed = (at) => {
    const q = new URL(at, 'https://api.github.com/').searchParams;
    const page = Number(q.get('page') ?? 1);
    const rows = s.prs.filter((p) => ['all', p.state].includes(q.get('state')) && (!q.has('base') || q.get('base') === p.base.ref));
    const next = rows.length > page * 2 ? `Link: <https://api.github.com/${at.replace(/&page=\d+$/, '')}&page=${page + 1}>; rel="next"\r\n` : '';
    return `HTTP/2.0 200 OK\r\nContent-Type: application/json\r\n${next}\r\n${JSON.stringify(rows.slice(page * 2 - 2, page * 2))}`;
  };
  const answer = (method, at, body) => {
    const p = s.prs.find((x) => new RegExp(`/pulls/${x.number}(?:/|$)`).test(at));
    if (at.includes('/pulls?')) return listed(at);
    if (at.includes('/files?')) return FILES;
    if (at.endsWith('/merge')) return Object.assign(p, { state: 'closed', merged_at: LATER, merge_commit_sha: MERGE }) && { sha: MERGE, merged: true, message: 'Pull Request successfully merged' };
    if (method === 'POST') return s.prs.push(pull(15, { title: body.title, body: body.body, head: { ref: body.head, sha: HEAD }, base: { ref: body.base, sha: BASE } })) && s.prs.at(-1);
    if (method === 'PATCH') return Object.assign(p, body);
    if (p) return p;
    const git = /\/git\/(trees|blobs)\/(\w+)$/.exec(at);
    if (git) return (git[1] === 'trees' ? trees : blobs)[git[2]];
    if (at.includes('actions/workflows?')) return { total_count: 2, workflows: Object.keys(YAML).map((name) => ({ name: name.replace(/\.yml$/, ''), path: `.github/workflows/${name}`, state: 'active' })) };
    if (at.includes('actions/runs?')) return { total_count: runs.length, workflow_runs: runs };
    throw new Error(`unexpected: ${method} ${at}`);
  };
  const exec = (_cmd, argv, opts = {}) => {
    s.calls.push(argv);
    if (argv[0] !== 'api' || argv[1] === 'graphql') {
      if (graphql) return graphql(argv);
      throw limit();
    }
    const method = argv.includes('--method') ? argv[argv.indexOf('--method') + 1] : 'GET';
    const at = String(argv.find((a) => /^(?:https:|repos\/)/.test(a))).replace(/^https:\/\/api\.github\.com\//, '');
    const body = opts.input == null ? undefined : JSON.parse(opts.input);
    const failed = fail(method, at);
    if (failed && !failed.lands) throw failed.error;
    const out = answer(method, at, body);
    if (method !== 'GET') s.writes.push([method, at, body]);
    if (failed) throw failed.error;
    if (argv.includes('--paginate')) return FILES.map((f) => f.filename).join('\n');
    if (argv.includes('--jq')) return out.html_url;
    return typeof out === 'string' ? out : JSON.stringify(out);
  };
  const ask = (args, input) => ghText(args, input, { run: exec, waits: [1], sleep: () => {}, onLimit: () => null });
  const host = () => githubHost({ sh: liveSh({ exec, sleep: () => assert.fail('the queue waits on nothing GitHub refused'), log: () => {} }) });
  const ci = () => githubCi({ sh: liveSh({ exec, sleep: () => assert.fail('the queue waits on nothing GitHub refused'), log: () => {} }) });
  return Object.assign(s, { exec, ask, host, ci, rest: () => s.calls.filter((a) => a[0] === 'api' && a[1] !== 'graphql') });
}

const R = ['--repo', 'o/r'];
const FILES_SHOWN = [
  { path: 'lib/a.mjs', additions: 3, deletions: 1, changeType: 'MODIFIED' },
  { path: 'lib/b.mjs', additions: 0, deletions: 9, changeType: 'DELETED' },
  { path: 'lib/c.mjs', additions: 0, deletions: 0, changeType: 'RENAMED' },
];
/** Each form the system passes, what gh prints for it (its `--json` keys sorted, as gh writes them), and what it writes. */
const CASES = [
  { args: ['pr', 'list', '--head', 'feat/12-x', '--state', 'all', '--json', 'number', '--limit', '1', '-q', '.[0].number'], out: '13' },
  { args: ['pr', 'list', '--head', 'feat/12-x', '--state', 'all', '--json', 'updatedAt', '--jq', '.[0].updatedAt // empty'], out: LATER },
  { args: ['pr', 'list', '--head', 'feat/9-none', '--state', 'all', '--json', 'number', '--jq', '.[0].number // empty'], out: '' },
  { args: ['pr', 'list', ...R, '--head', 'feat/12-x', '--state', 'all', '--limit', '100', '--json', 'number,state,closedAt,headRefOid'], out: [{ closedAt: LATER, headRefOid: HEAD, number: 13, state: 'MERGED' }, { closedAt: LATER, headRefOid: HEAD, number: 12, state: 'CLOSED' }] },
  { args: ['pr', 'list', ...R, '--state', 'open', '--json', 'number,headRefName', '--limit', '200'], out: [{ headRefName: 'feat/14-x', number: 14 }, { headRefName: 'feat/11-x', number: 11 }] },
  { args: ['pr', 'list', ...R, '--state', 'open', '--limit', '200', '--json', 'number,title,headRefName,isDraft'], out: [{ headRefName: 'feat/14-x', isDraft: false, number: 14, title: 'Car 14' }, { headRefName: 'feat/11-x', isDraft: true, number: 11, title: 'Car 11' }] },
  { args: ['pr', 'list', ...R, '--head', 'feat/12-x', '--base', 'main', '--state', 'merged', '--limit', '20', '--json', 'number,headRefOid'], out: [{ headRefOid: HEAD, number: 13 }] },
  { args: ['pr', 'list', ...R, '--head', 'feat/12-x', '--base', 'main', '--state', 'merged', '--limit', '1', '--json', 'number,mergeCommit'], out: [{ mergeCommit: { oid: MERGE }, number: 13 }] },
  { args: ['pr', 'list', ...R, '--head', 'feat/12-x', '--base', 'main', '--state', 'all', '--limit', '1', '--json', 'number,state,mergeCommit'], out: [{ mergeCommit: { oid: MERGE }, number: 13, state: 'MERGED' }] },
  { args: ['pr', 'list', '--head', 'feat/14-x', '--base', 'main', '--state', 'open', '--json', 'url', '--jq', '.[0].url // ""'], out: url(14) },
  { args: ['pr', 'list', '--state', 'open', '--limit', '200', '--json', 'number,title,headRefName,isCrossRepository'], out: [{ headRefName: 'feat/14-x', isCrossRepository: false, number: 14, title: 'Car 14' }, { headRefName: 'feat/11-x', isCrossRepository: false, number: 11, title: 'Car 11' }] },
  { args: ['pr', 'list', ...R, '--state', 'merged', '--limit', '5', '--json', 'number,headRefName,title'], out: [{ headRefName: 'feat/12-x', number: 13, title: 'Car 13' }] },
  { args: ['pr', 'list', ...R, '--state', 'closed', '--json', 'number', '-L', '1'], out: [{ number: 13 }] },
  { args: ['pr', 'list', ...R, '--head', 'feat/11-x', '--state', 'open', '--json', 'number'], out: [{ number: 11 }] },
  { args: ['pr', 'view', '13', '--json', 'files,headRefName,mergeCommit'], out: { files: FILES_SHOWN, headRefName: 'feat/12-x', mergeCommit: { oid: MERGE } } },
  { args: ['pr', 'view', '13', '--json', 'baseRefOid'], out: { baseRefOid: BASE } },
  { args: ['pr', 'view', '13', '--json', 'updatedAt', '--jq', '.updatedAt'], out: LATER },
  { args: ['pr', 'view', '13', '--json', 'mergeCommit', '--jq', '.mergeCommit.oid'], out: MERGE },
  { args: ['pr', 'view', '13', '--json', 'mergedAt'], out: { mergedAt: LATER } },
  { args: ['pr', 'view', '12', '--json', 'state', '--jq', '.state'], out: 'CLOSED' },
  { args: ['pr', 'view', '14', '--json', 'title', '--jq', '.title'], out: 'Car 14' },
  { args: ['pr', 'view', '14', '--json', 'headRefOid', '--repo', 'o/r'], out: { headRefOid: HEAD } },
  { args: ['pr', 'view', '14', '-R', 'o/r', '--json', 'number,title,headRefOid,headRefName,baseRefName,state,mergeCommit'], out: { baseRefName: 'main', headRefName: 'feat/14-x', headRefOid: HEAD, mergeCommit: null, number: 14, state: 'OPEN', title: 'Car 14' } },
  { args: ['pr', 'view', '11', '--json', 'isDraft,url,createdAt,closedAt,body,labels'], out: { body: '', closedAt: null, createdAt: AT, isDraft: true, labels: [], url: url(11) } },
  { args: ['pr', 'view', '14', '--json', 'labels', '--jq', '.labels'], out: [{ color: 'FBCA04', description: '', id: 'LA_1', name: 'P2' }] },
  { args: ['pr', 'create', ...R, '--base', 'train/0.8.8', '--head', 'feat/15-x', '--title', 'A car (#15)', '--body', 'Refs #1'], out: url(15), writes: [['POST', 'repos/o/r/pulls', { title: 'A car (#15)', body: 'Refs #1', head: 'feat/15-x', base: 'train/0.8.8' }]] },
  { args: ['pr', 'create', '--base', 'main', '--head', 'feat/15-x', '--title', 'v1.0.0', '--body-file', '-'], input: 'from a file', out: url(15), writes: [['POST', 'repos/{owner}/{repo}/pulls', { title: 'v1.0.0', body: 'from a file', head: 'feat/15-x', base: 'main' }]] },
  { args: ['pr', 'create', '--base', 'main', '--head', 'feat/15-x', '--title', 'a', '--body', 'b', '--draft'], out: url(15), writes: [['POST', 'repos/{owner}/{repo}/pulls', { title: 'a', body: 'b', head: 'feat/15-x', base: 'main', draft: true }]] },
  { args: ['pr', 'edit', '14', ...R, '--base', 'train/0.8.8'], out: url(14), writes: [['PATCH', 'repos/o/r/pulls/14', { base: 'train/0.8.8' }]] },
  { args: ['pr', 'edit', '14', '--title', 'v0.8.8 Car 14 (#14)'], out: url(14), writes: [['PATCH', 'repos/{owner}/{repo}/pulls/14', { title: 'v0.8.8 Car 14 (#14)' }]] },
  { args: ['pr', 'merge', '14', '--merge', '--match-head-commit', HEAD], out: '', writes: [['PUT', 'repos/{owner}/{repo}/pulls/14/merge', { merge_method: 'merge', sha: HEAD }]] },
  { args: ['pr', 'merge', '14', ...R, '--merge'], out: '', writes: [['PUT', 'repos/o/r/pulls/14/merge', { merge_method: 'merge' }]] },
  { args: ['pr', 'merge', '13', '-m'], out: '', writes: [] },
];
// gh's GraphQL gives what REST cannot: a commit's co-authors as accounts, and the issues a pull request closes (#2296).
const DECLINED = new Set(['pr view commits', 'pr view closingIssuesReferences']);

// protects: [2292-5b5f22] a pull-request command answered over REST otherwise than gh answers it, or a write made otherwise
test('[2292-5b5f22] with GraphQL refused, each pr form the system passes prints what gh prints and writes what gh writes', () => {
  for (const c of CASES) {
    const g = github();
    const said = c.args.join(' ');
    assert.equal(g.ask(c.args, c.input), typeof c.out === 'string' ? c.out : JSON.stringify(c.out), said);
    assert.deepEqual(g.writes, c.writes ?? [], said);
    assert.equal(g.calls.filter((a) => a[0] !== 'api').length, 1, `${said}: GraphQL once, then REST`);
  }
  const listed = github();
  listed.ask(CASES[3].args);
  assert.equal(listed.rest()[0].at(-1), 'repos/o/r/pulls?state=all&sort=created&direction=desc&per_page=100', 'newest first, as gh orders them');
  const forked = github({ prs: [...PRS, pull(9, { state: 'closed', closed_at: AT, head: { ref: 'feat/12-x', sha: HEAD, repo: null } })] });
  assert.equal(forked.ask(['pr', 'list', '--head', 'feat/12-x', '--state', 'all', '--json', 'number']), '[{"number":13},{"number":12},{"number":9}]', "a deleted fork's pull request on the branch's name, as gh finds it");
  const forks = [pull(16, { head: { ref: 'feat/14-x', sha: HEAD, repo: { full_name: 'x/r' } } }), pull(15, { head: { ref: 'feat/14-x', sha: HEAD, repo: null } })];
  assert.equal(github({ prs: [...forks, ...PRS] }).ask(['pr', 'list', '--head', 'feat/14-x', '--state', 'open', '--json', 'number,isCrossRepository']), JSON.stringify([16, 15, 14].map((number) => ({ isCrossRepository: number !== 14, number }))), "a fork's, one whose fork is gone, and our own");
});

/** Each pr command the code sends, as `pr <verb> <flag or field>`. @param {string} text */
const asked = (text) =>
  [...text.matchAll(/[[(]\s*'pr', '(list|create|edit|merge|view)'[^\]\n]*/g)].flatMap(([line, verb]) => [
    ...[...line.matchAll(/'(--?[a-z-]+)'/g)].map((m) => `pr ${verb} ${m[1]}`),
    ...(/'--json', '([^']+)'/.exec(line)?.[1].split(',') ?? []).map((field) => `pr ${verb} ${field}`),
  ]);
/** @param {string} dir @returns {string[]} */
const sources = (dir) => fs.readdirSync(path.join(ROOT, dir), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.mjs') && !/(?:^|\/)(?:test|node_modules)\//.test(f)).map((f) => path.join(ROOT, dir, f));

// protects: [2292-5b5f22] a pr flag or field added to the code that its twin cannot answer, found only under a limit
test('[2292-5b5f22] the fixtures pass every flag and field the code passes to a pr command but the two REST lacks', () => {
  const code = ['train', 'quality', 'lib', 'ci', 'cloud-reviewer'].flatMap(sources).flatMap((f) => asked(fs.readFileSync(f, 'utf8')));
  assert.ok(code.includes('pr merge --match-head-commit') && code.includes('pr view headRefOid') && code.includes('pr list isCrossRepository'), 'the scan reads the code');
  const covered = new Set(CASES.flatMap((c) => asked(`[${c.args.map((x) => `'${x}'`).join(', ')}]`)));
  assert.deepEqual([...new Set(code.filter((x) => !covered.has(x) && !DECLINED.has(x)))], []);
  for (const field of ['commits', 'closingIssuesReferences']) assert.equal(restFallback(['pr', 'view', '12', '--json', `headRefName,${field}`]), null, field);
});

// protects: [2292-5b5f22] a twin that answers or writes where gh would refuse, or answer otherwise
test('[2292-5b5f22] a form or a pull request gh would treat otherwise is declined, and nothing is written', () => {
  for (const args of [
    ['pr', 'view', 'feat/12-x', '--json', 'state'],
    ['pr', 'view', '12'],
    ['pr', 'view', '12', '--json', 'state', '--jq', '.labels[0]'],
    ['pr', 'list', '--search', 'x', '--json', 'number'],
    ['pr', 'list', '--label', 'P2', '--json', 'number'],
    ['pr', 'list', '--state', 'draft', '--json', 'number'],
    ['pr', 'list', '--head', 'o:feat/12-x', '--json', 'number'],
    ['pr', 'list', '--json', 'number', '--jq', '.[].number'],
    ['pr', 'list', '--json', 'number', '--limit', '0'],
    ['pr', 'create', '--title', 'a', '--body', 'b'],
    ['pr', 'create', '--base', 'main', '--head', 'fork:b', '--title', 'a', '--body', 'b'],
    ['pr', 'create', '--base', 'main', '--head', 'b', '--title', 'a', '--body-file', 'body.md'],
    ['pr', 'edit', '12', '--body', 'b'],
    ['pr', 'edit', '12', '--title', ''],
    ['pr', 'edit', '12', '--title', 'a', '--base', ''],
    ['pr', 'merge', '12'],
    ['pr', 'merge', '12', '--squash'],
    ['pr', 'merge', '12', '--merge', '--auto'],
    ['pr', 'merge', '12', '--merge', '--delete-branch'],
    ['pr', 'merge', '12', '--merge', '--match-head-commit', 'abc123'],
    ['api', 'graphql', '-f', 'query=query { viewer { login } }'],
    [...workflowsRead(HEAD), '--jq', '.data'],
  ]) {
    assert.equal(restFallback(args, 'stdin'), null, args.join(' '));
  }
  const unanswered = (/** @type {Parameters<typeof github>[0]} */ o, /** @type {string[]} */ args) => {
    const g = github(o);
    assert.throws(() => g.ask(args), (e) => /rate limit/.test(e.stderr), args.join(' '));
    assert.deepEqual(g.writes, [], args.join(' '));
  };
  for (const over of [{ mergeable_state: 'blocked' }, { mergeable_state: 'behind' }, { mergeable_state: 'dirty' }, { mergeable_state: 'unknown' }, { draft: true }, { state: 'closed' }]) unanswered({ prs: [pull(14, over)] }, ['pr', 'merge', '14', '--merge']);
  const moved = github({ fail: (method) => (method === 'PUT' ? { error: http(409) } : null) });
  assert.throws(() => moved.ask(['pr', 'merge', '14', '--merge', '--match-head-commit', HEAD]), (e) => /HTTP 409/.test(e.stderr) && !e.indeterminate, 'a head that moved is refused by GitHub, and nothing landed');
});

// protects: [2292-4225b0] a merge said done, or said not made, on a REST answer that was lost
test('[2292-4225b0] a merge whose REST answer is lost is indeterminate, never made again, and read back before it is said done', () => {
  for (const lands of [true, false]) {
    const g = github({ fail: (method) => (method === 'PUT' ? { error: http(502), lands } : null) });
    const host = g.host();
    const merge = host.merge(14, HEAD);
    assert.deepEqual([merge.ok, !merge.ok && /** @type {any} */ (merge.cause).indeterminate], [false, true]);
    assert.deepEqual(g.writes, lands ? [['PUT', 'repos/{owner}/{repo}/pulls/14/merge', { merge_method: 'merge', sha: HEAD }]] : []);
    assert.equal(g.calls.filter((a) => a.includes('PUT')).length, 1, 'the merge is never made again');

    const again = github({ fail: (method) => (method === 'PUT' ? { error: http(502), lands } : null) });
    const read = () => mergeOrRead({ host: again.host(), pr: 14, head: HEAD, version: null });
    if (lands) assert.doesNotThrow(read);
    else assert.throws(read, (e) => e.merged === 'issued' && /PR #14 reads OPEN after it/.test(e.message));
    const after = again.calls.findIndex((a) => a.includes('PUT'));
    assert.deepEqual(again.calls.slice(after + 1).map((a) => a.slice(0, 2).join(' ')), ['pr view', 'api repos/{owner}/{repo}/pulls/14'], "then the PR's state, over REST too");
  }
  const unsaid = github();
  const exec = (/** @type {string} */ cmd, /** @type {string[]} */ argv, /** @type {any} */ opts) => (argv.includes('PUT') ? '{"merged":false}' : unsaid.exec(cmd, argv, opts));
  const host = githubHost({ sh: liveSh({ exec, sleep: () => {}, log: () => {} }) });
  assert.equal(/** @type {any} */ (host.merge(14, HEAD)).cause?.indeterminate, true, 'a twin that wrote and has no answer');
  assert.throws(() => mergeOrRead({ host, pr: 14, head: HEAD, version: null }), (e) => e.merged === 'issued');
});

// protects: [2292-4225b0] an ambiguous merge sent to REST, which could land it twice
test('[2292-4225b0] the queue sends a merge GitHub refused to REST at once with no wait, and one that ran out its time never', () => {
  const refused = github();
  assert.equal(refused.host().merge(14, HEAD).ok, true);
  assert.deepEqual(refused.writes, [['PUT', 'repos/{owner}/{repo}/pulls/14/merge', { merge_method: 'merge', sha: HEAD }]]);

  const slow = github({ graphql: (argv) => {
    if (argv[1] === 'merge') throw Object.assign(new Error('spawnSync gh ETIMEDOUT'), { code: 'ETIMEDOUT', stderr: '' });
    return argv[1] === 'view' ? 'OPEN' : '';
  } });
  assert.throws(() => mergeOrRead({ host: slow.host(), pr: 14, head: HEAD, version: null }), (e) => e.merged === 'issued');
  assert.deepEqual([slow.rest(), slow.writes], [[], []], 'an ambiguous merge is read back, never made over REST');

  const host = github().host();
  assert.deepEqual([host.field(14, 'state'), host.field(13, 'mergeCommit'), host.field(14, 'base')].map((r) => r.ok && r.value), ['OPEN', MERGE, 'main']);
  assert.deepEqual(host.view(14), { ok: true, value: { head: HEAD, branch: 'feat/14-x', title: 'Car 14' } });
  assert.deepEqual(host.openPrs(), { ok: true, value: [{ number: 14, title: 'Car 14', branch: 'feat/14-x' }, { number: 11, title: 'Car 11', branch: 'feat/11-x' }] });
  assert.deepEqual(host.setTitle(14, 'v0.8.8 Car 14'), { ok: true, value: null });
});

const ran = (file, suite) => ({ id: suite, workflow_id: suite, name: file.replace(/\.yml$/, ''), path: `.github/workflows/${file}`, status: 'completed', conclusion: 'success', check_suite_id: suite, run_attempt: 1 });

// protects: [2292-aa119c] the registration read failing, or misreading which workflows apply, while GraphQL is refused
test('[2292-aa119c] with GraphQL refused, the registration reads the same workflows and verdicts over REST; a folder or file that does not read holds', () => {
  const both = (/** @type {Parameters<typeof github>[0]} */ o = {}) => {
    const over = github(o);
    const graphql = github({ ...o, graphql: (argv) => (argv[1] === 'graphql' ? JSON.stringify(graphqlOf(o.files, o)) : JSON.stringify({ headRefOid: HEAD, headRefName: 'feat/14-x', baseRefName: 'main' })) });
    const [rest, gql] = [over.ci().registration(14, HEAD), graphql.ci().registration(14, HEAD)];
    assert.deepEqual(rest, gql);
    return { r: rest, over };
  };
  assert.deepEqual(both().r.value, { state: 'incomplete', producers: [], reason: 'not registered yet: ci' });
  assert.deepEqual(both({ runs: [ran('ci.yml', 7)] }).r.value, { state: 'complete', producers: [{ name: 'ci', run: 7, attempt: 1, done: true, conclusion: 'success' }], reason: '' });
  assert.deepEqual(both({ workflows: false }).r.value, { state: 'none', producers: [], reason: '' });
  const binary = both({ files: { ...YAML, 'ci.yml': Buffer.from('on:\0push') } }).r.value;
  assert.deepEqual([binary.state, binary.reason], ['unknown', 'it cannot be told whether GitHub starts ci (its on: is not read here (its text is not readable))']);

  const rest = /** @type {any} */ (restFallback(workflowsRead(HEAD)));
  assert.equal(rest.compound((argv) => github().exec('gh', argv)), JSON.stringify(graphqlOf()), 'the same answer, byte for byte');
  for (const files of [{ 'ci.yml': Buffer.from([0x6f, 0x6e, 0x3a, 0xe9]) }, { 'ci.yml': 'x'.repeat(100_001) }]) assert.equal(rest.compound((argv) => github({ files }).exec('gh', argv)), null, 'a text GitHub may read otherwise is not answered');

  for (const at of ['/git/trees/workflows', '/git/blobs/blob0']) {
    const unread = github({ fail: (_, where) => (where.endsWith(at) ? { error: http(500) } : null) });
    const r = githubCi({ sh: liveSh({ exec: unread.exec, sleep: () => {}, log: () => {} }) }).registration(14, HEAD);
    assert.equal(r.ok, false, `${at}: not read, as when GraphQL fails today, so the queue holds`);
  }
});
