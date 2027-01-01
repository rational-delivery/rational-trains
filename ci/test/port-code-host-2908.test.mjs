import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { fakeHost } from '../../lib/code-host/fake.mjs';
import { githubCi } from '../../lib/code-host/github/ci.mjs';
import { githubHost } from '../../lib/code-host/github/pr.mjs';
import { restFallback } from '../../lib/code-host/github/gh/twins.mjs';
import { workflowsRead } from '../../lib/code-host/github/gh/twins/pr.mjs';
import { liveSh, RETRY_WAITS_MS } from '../../train/release-queue.mjs';

const [A, B, C, D] = ['a', 'b', 'c', 'd'].map((c) => c.repeat(40));
const REPO = 'o/r';
const AT = '2026-12-30T10:00:00Z';
const LATER = '2026-12-30T11:00:00Z';
const COMMIT = {
  sha: A,
  parents: [B],
  message: 'A change (#70)\n\nCo-Authored-By: Claude <claude@code.example>',
  authoredAt: AT,
  committedAt: LATER,
  authors: [{ name: 'Ann', email: 'ann@code.example', login: 'ann' }, { name: 'Claude', email: 'claude@code.example', login: null }],
};
const CHANGES = [
  { path: 'lib/b.mjs', previous: 'lib/a.mjs', change: 'renamed', additions: 1, deletions: 2, patch: '@@ -1 +1 @@' },
  { path: 'logo.png', previous: null, change: 'added', additions: 0, deletions: 0, patch: null },
];
const SAID = { id: '101', author: 'owner', standing: 'owner', body: 'two\nlines', url: 'https://code.example/pull/7#issuecomment-101', createdAt: AT, edited: false };
const ACCOUNT = { id: '1', login: 'owner', email: '1+owner@users.noreply.github.com' };
const REPOSITORY = { owner: 'o', name: 'r', url: 'https://code.example/o/r', visibility: 'private', ownedBy: 'person' };
const PUSH = { id: '5', at: AT, after: A, kind: 'push' };

const world = (over = {}) => ({
  prs: [
    { number: 7, head: A, baseHead: B, state: 'OPEN', title: 'Seven', branch: 'feat/70-seven', base: 'train/1', draft: true, files: CHANGES, commits: [COMMIT], comments: [SAID], closes: [71] },
    { number: 8, head: C, state: 'MERGED', title: 'Eight', branch: 'by-hand', base: 'main', mergeCommit: D, mergedAt: LATER, closes: [80] },
    { number: 9, head: C, state: 'OPEN', title: 'Nine', branch: 'by-hand-too', base: 'main' },
  ],
  repository: REPOSITORY,
  account: ACCOUNT,
  collaborators: ['owner', 'ann'],
  commits: { 'refs/tags/v1': COMMIT },
  changed: { [A]: CHANGES },
  ahead: { 'main...train/1': 2 },
  trees: { 'train/1': { 'docs/a b.md': 'text', 'docs/deep/c.md': 'deep', VERSION: '1.0.0' } },
  pushes: { 'train/1': [PUSH] },
  statuses: { [A]: [{ context: 'size', state: 'success', description: 'small' }] },
  tags: ['v1', 'v2', 'x1'],
  releases: [{ tag: 'v1', draft: true, assets: { 'a.txt': 'A', 'b.txt': 'B' } }],
  ...over,
});

const failed = (stderr, stdout = '') => Object.assign(new Error('Command failed: gh'), { stderr, stdout });
const lines = (rows) => rows.map((r) => `${typeof r === 'string' ? r : JSON.stringify(r)}\n`).join('');
const flag = (args, name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);

const rawPr = (p) => ({
  ...{ number: p.number, title: p.title, body: p.body ?? '', state: p.state, isDraft: p.draft ?? false, url: `https://code.example/pull/${p.number}`, mergeCommit: p.mergeCommit ? { oid: p.mergeCommit } : null },
  ...{ headRefName: p.branch, headRefOid: p.head, baseRefName: p.base, baseRefOid: p.baseHead ?? '', createdAt: AT, updatedAt: AT, closedAt: p.mergedAt ?? null, mergedAt: p.mergedAt ?? null, isCrossRepository: p.fork ?? false },
  closingIssuesReferences: (p.closes ?? []).map((number) => ({ number })),
  files: (p.files ?? []).map(({ path: file, additions, deletions }) => ({ path: file, additions, deletions })),
});
const rawChange = (f) => ({ filename: f.path, status: f.change, additions: f.additions, deletions: f.deletions, ...(f.previous ? { previous_filename: f.previous } : {}), ...(f.patch ? { patch: f.patch } : {}) });
const rawCommit = (c) => ({ sha: c.sha, parents: c.parents.map((sha) => ({ sha })), author: { login: c.authors[0].login }, commit: { message: c.message, author: { name: c.authors[0].name, email: c.authors[0].email, date: c.authoredAt }, committer: { date: c.committedAt } } });
const rawComment = (c) => ({ id: Number(c.id), author: c.author, association: 'OWNER', body: c.body, url: c.url, createdAt: c.createdAt, updatedAt: c.edited ? LATER : c.createdAt, minimized: null });

/** GitHub as `gh` answers for it, over a world of the fake's; `calls` keeps each command. */
function simulated(given) {
  const w = structuredClone(given);
  const calls = [];
  const find = (n) => w.prs.find((p) => p.number === Number(n)) ?? assert.fail(`#${n}`);
  const lost = (op) => {
    if (w.fail?.[op] === 'timeout') throw Object.assign(new Error(`${op} was stopped`), { timedOut: true });
  };
  const picked = (p, args) => JSON.stringify(Object.fromEntries(flag(args, '--json').split(',').map((f) => [f, rawPr(p)[f]])));
  const PR = {
    view: (n, args) => {
      const p = w.prs.find((x) => x.number === Number(n));
      if (!p) throw failed(`GraphQL: Could not resolve to a PullRequest with the number of ${n}. (repository.pullRequest)`);
      if (w.fail?.links && flag(args, '--json').includes('closing')) throw failed('GraphQL: API rate limit exceeded');
      return flag(args, '--jq') === '.headRefName' ? `${p.branch}\n` : picked(p, args);
    },
    list: (_n, args) => {
      const [state, head, base] = ['--state', '--head', '--base'].map((f) => flag(args, f));
      const rows = w.prs.filter((p) => (state === 'all' || p.state === state.toUpperCase()) && (head ?? p.branch) === p.branch && (base ?? p.base) === p.base);
      return `[${rows.reverse().slice(0, Number(flag(args, '--limit'))).map((p) => picked(p, args)).join(',')}]`;
    },
    create: (_n, args) => {
      const number = w.prs.length + 7;
      w.prs.push({ number, head: B, state: 'OPEN', title: flag(args, '--title'), body: flag(args, '--body'), branch: flag(args, '--head'), base: flag(args, '--base'), draft: args.includes('--draft') });
      return `https://code.example/pull/${number}\n`;
    },
    edit: (n, args) => {
      lost(args.includes('--base') ? 'setBase' : 'setTitle');
      find(n).base = flag(args, '--base');
      return `https://code.example/pull/${n}`;
    },
    ready: (n) => {
      lost('endDraft');
      find(n).draft = false;
      return '';
    },
    merge: (n, args) => {
      lost('merge');
      if (find(n).head !== flag(args, '--match-head-commit')) throw failed('GraphQL: Head branch was modified. Review and try the merge again.');
      Object.assign(find(n), { state: 'MERGED', mergeCommit: D });
      return '';
    },
    comment: (n, _args, body) => {
      const url = `https://code.example/pull/${n}#issuecomment-102`;
      (find(n).comments ??= []).push({ ...SAID, id: '102', url, body });
      return url;
    },
  };
  const gone = () => {
    throw failed('gh: Not Found (HTTP 404)');
  };
  const folder = (file, ref) => Object.keys(w.trees[ref] ?? {}).filter((p) => p.startsWith(`${file}/`)).map((p) => p.slice(file.length + 1).split('/')[0]);
  const API = [
    [/^repos\/o\/r$/, () => JSON.stringify({ name: 'r', html_url: REPOSITORY.url, visibility: 'private', owner: { login: 'o', type: 'User' } })],
    [/^user$/, () => JSON.stringify({ id: 1, login: 'owner' })],
    [/^rate_limit$/, () => JSON.stringify({ resources: { core: w.budget } })],
    [/\/collaborators$/, () => lines(w.collaborators)],
    [/\/pulls\/(\d+)\/files\?/, ([, n]) => JSON.stringify([find(n).files.map(rawChange)])],
    [/\/pulls\/(\d+)\/commits\?/, ([, n]) => JSON.stringify([find(n).commits.map(rawCommit)])],
    [/\/issues\/(\d+)\/comments\?/, ([, n]) => lines((find(n).comments ?? []).map(rawComment))],
    [/\/issues\/comments\/(\d+)$/, ([, id], args) => Object.assign(w.prs.flatMap((p) => p.comments ?? []).find((c) => c.id === id), { body: args.at(-1).slice('body='.length), edited: true }) && '{}'],
    [/\/commits\/(\w{40})\/statuses\?/, ([, sha]) => JSON.stringify(w.statuses[sha] ?? [])],
    [/\/commits\/(\w{40})\?per_page=100&page=1$/, ([, sha]) => JSON.stringify({ sha, files: w.changed[sha].map(rawChange) })],
    [/\/commits\/(.+)$/, ([, ref]) => {
      if (!w.commits[ref]) throw failed(`gh: No commit found for SHA: ${ref} (HTTP 422)`);
      return JSON.stringify(rawCommit(w.commits[ref]));
    }],
    [/\/compare\/(.+)$/, ([, range]) => `${w.ahead[range] ?? gone()}\n`],
    [/\/contents\/(.+)\?ref=(.+)$/, ([, file, ref], args) => {
      const at = decodeURIComponent(file);
      if (args.includes('-H')) return w.trees[ref]?.[at] ?? gone();
      return folder(at, ref).length ? lines([...new Set(folder(at, ref))]) : gone();
    }],
    [/\/activity\?ref=refs%2Fheads%2F(.+)&per_page=100$/, ([, branch]) => lines([...w.pushes[decodeURIComponent(branch)].map((p) => ({ ...p, id: Number(p.id) })), { id: 4, after: B, at: AT, kind: 'pr_merge' }])],
    [/\/statuses\/(\w{40})$/, ([, sha], args) => {
      const fields = Object.fromEntries(args.filter((_, i) => args[i - 1] === '-f').map((f) => f.split('=')));
      (w.statuses[sha] ??= []).unshift(fields);
      return '{}';
    }],
    [/\/matching-refs\/tags\/(.*)$/, ([, prefix]) => lines(w.tags.filter((t) => t.startsWith(prefix)).map((t) => `refs/tags/${t}`))],
    [/user\/starred\/o\/r$/, (_m, args) => (args.includes('PUT') ? ((w.starred = true), '') : w.starred ? '' : gone())],
  ];
  const linked = (p) => ({ ...rawPr(p), closingIssuesReferences: { nodes: (p.closes ?? []).map((number) => ({ number, url: `https://tracker.example/issues/${number}`, createdAt: AT, body: '', parent: null })) } });
  const graphql = (args) => {
    const given = (name) => args.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);
    const asked = w.prs.find((p) => p.number === Number(given('pr')));
    if (given('pr')) return JSON.stringify({ data: { repository: { pullRequest: asked ? { ...linked(asked), commits: { nodes: (asked.commits ?? []).map((c) => ({ commit: { oid: c.sha, committedDate: c.committedAt } })) } } : null } } });
    if (given('base')) return JSON.stringify({ data: { repository: { pullRequests: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: w.prs.filter((p) => p.state === 'MERGED' && p.base === given('base')).map(linked) } } } });
    const paths = [...args.at(-1).matchAll(/(p(\d+)): /g)].map(([, alias, n]) => [alias, w.prs.find((p) => p.number === Number(n))]);
    if (paths.length) return JSON.stringify({ data: { repository: Object.fromEntries(paths.map(([alias, p]) => [alias, p ? { merged: p.state === 'MERGED', mergedAt: p.mergedAt ?? null, baseRefName: p.base, files: { totalCount: (p.files ?? []).length, nodes: (p.files ?? []).map((f) => ({ path: f.path, changeType: f.change.toUpperCase() })) } } : null])) } });
    const repository = {};
    const errors = [];
    for (const [, alias, n] of args.at(-1).matchAll(/(pr(\d+)): /g)) {
      const p = w.prs.find((x) => x.number === Number(n));
      repository[alias] = p ? rawPr(p) : null;
      if (!p) errors.push({ type: w.fail?.batch ?? 'NOT_FOUND', path: ['repository', alias], message: `no #${n}` });
    }
    if (errors.length) throw failed('gh: Could not resolve', JSON.stringify({ data: { repository }, errors }));
    return JSON.stringify({ data: { repository } });
  };
  const sh = (cmd, args, opts) => {
    calls.push([cmd, ...args]);
    if (args[0] === 'pr') return PR[args[1]](args[2], args, opts?.input);
    if (args[1] === 'graphql') return graphql(args);
    if (args[0] === 'search') return JSON.stringify(w.prs.filter((p) => p.comments?.some((c) => c.body.includes('two'))).map(({ number }) => ({ number })));
    const at = args.find((x) => /^(?:repos\/|\/?user|rate_limit$)/.test(x));
    for (const [re, answer] of API) if (re.test(at)) return answer(re.exec(at), args);
    return gone();
  };
  const RELEASE = {
    view: (r) => JSON.stringify({ isDraft: r.draft, isImmutable: true, url: `https://code.example/releases/${r.tag}`, publishedAt: r.draft ? null : AT, assets: Object.keys(r.assets).map((name) => ({ name })) }),
    download: (r, args) => {
      const wanted = args.filter((_, i) => args[i - 1] === '--pattern');
      for (const [name, text] of Object.entries(r.assets)) if (!wanted.length || wanted.includes(name)) fs.writeFileSync(path.join(flag(args, '--dir'), name), text, { flag: 'wx' });
      return '';
    },
    edit: (r, args) => {
      if (args.includes('--draft=false')) r.draft = false;
      return '';
    },
  };
  const gh = (args) => {
    calls.push(['gh', ...args]);
    const [, verb, tag] = args;
    if (verb === 'create' && w.tags.includes(tag)) {
      w.releases.push({ tag, draft: false, assets: Object.fromEntries(args.slice(args.indexOf('--notes') + 2).map((f) => [path.basename(f), fs.readFileSync(f, 'utf8')])) });
      return { status: 0, stdout: `https://code.example/releases/${tag}\n`, stderr: '' };
    }
    const r = w.releases.find((x) => x.tag === tag);
    return r ? { status: 0, stdout: RELEASE[verb](r, args), stderr: '' } : { status: 1, stdout: '', stderr: 'release not found\n' };
  };
  return { sh, gh, calls };
}

const HOSTS = [
  ['GitHub', (w) => githubHost({ ...simulated(w), repo: REPO })],
  ['the fake host', (w) => fakeHost(w)],
];

const value = (r) => (assert.equal(r.ok, true, r.ok ? '' : `${r.op} refused: ${r.reason}`), r.value);
const refusal = ({ ok, op, timedOut, indeterminate }) => [ok, op, timedOut, indeterminate];
const folder = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'port-2908-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

for (const [label, make] of HOSTS) {
  // protects: [2908-70faee] a pull request listed, read or opened otherwise by one host than by the other
  test(`[2908-70faee] ${label}: pull requests are listed, read, opened and commented on`, () => {
    const host = make(world());
    const listed = (filter) => value(host.prs(filter, ['number'])).map((p) => p.number);
    assert.deepEqual([listed({ state: 'open' }), listed({ state: 'all', limit: 2 }), listed({ state: 'merged', base: 'main' }), listed({ state: 'all', branch: 'feat/70-seven' }), listed({ state: 'open', branch: 'none' })], [[9, 7], [9, 8], [8], [7], []]);
    assert.deepEqual(value(host.pr(7, ['title', 'state', 'draft', 'branch', 'head', 'base', 'baseHead', 'mergeCommit'])), { title: 'Seven', state: 'OPEN', draft: true, branch: 'feat/70-seven', head: A, base: 'train/1', baseHead: B, mergeCommit: null });
    assert.deepEqual([value(host.pr(8, ['mergeCommit', 'mergedAt'])), value(host.pr(404, ['title']))], [{ mergeCommit: D, mergedAt: LATER }, null]);
    assert.deepEqual(value(host.prsOf([8, 404, 7], ['number', 'state', 'mergeCommit'])).map(value), [{ number: 8, state: 'MERGED', mergeCommit: D }, null, { number: 7, state: 'OPEN', mergeCommit: null }]);
    assert.deepEqual([value(host.changes(7)), value(host.commits(7)), value(host.comments(7)), value(host.comments(9))], [CHANGES, [COMMIT], [SAID], []]);
    const { number, url } = value(host.openPr({ title: 'Ten', body: 'Refs #1', branch: 'feat/100-ten', base: 'main', draft: true }));
    assert.match(url, new RegExp(`/pull/${number}$`));
    assert.deepEqual(value(host.pr(number, ['title', 'body', 'branch', 'base', 'draft'])), { title: 'Ten', body: 'Refs #1', branch: 'feat/100-ten', base: 'main', draft: true });
    const said = value(host.comment(9, 'one'));
    value(host.editComment(said.id, 'a=b\nc'));
    assert.deepEqual(value(host.comments(9)).map((c) => [c.id, c.url, c.body, c.edited]), [[said.id, said.url, 'a=b\nc', true]]);
  });

  // protects: a car's row made from another pull request, link, commit or file on one host than on the other (unit)
  test(`${label}: a car's pull request is read whole, with those merged into a branch and their paths`, () => {
    const link = (number) => ({ number, url: `https://tracker.example/issues/${number}`, createdAt: AT, body: '', train: null });
    const merged = { ...world().prs[1], files: CHANGES, comments: [SAID] };
    const host = make(world({ prs: [{ ...world().prs[0], createdAt: AT, links: [link(71)] }, { ...merged, createdAt: AT }], budget: { remaining: 9, reset: 1 } }));
    const car = value(host.carPr(7));
    assert.deepEqual([car.branch, car.state, car.head, car.mergeCommit, car.closes, car.commits], ['feat/70-seven', 'OPEN', A, null, { issues: [link(71)], named: [] }, [{ sha: A, committedAt: LATER }]]);
    assert.deepEqual([value(host.carPr(8)).mergeCommit, value(host.carPr(404))], [D, null]);
    assert.deepEqual([value(host.carPrs('main')), value(host.carPrs('none'))], [[{ number: 8, title: 'Eight', branch: 'by-hand', createdAt: AT, closes: { issues: [{ number: 80, train: null }], named: [] } }], []]);
    assert.deepEqual(value(host.pr(7, ['files'])).files, CHANGES.map(({ path: file, additions, deletions }) => ({ path: file, additions, deletions })));
    const paths = CHANGES.map(({ path: file, change }) => ({ path: file, change }));
    assert.deepEqual(value(host.pathsOf([7, 8])), [{ number: 7, merged: false, mergedAt: null, base: 'train/1', files: [] }, { number: 8, merged: true, mergedAt: LATER, base: 'main', files: paths }]);
    assert.equal(host.pathsOf([8, 404]).ok, false, 'one that is not there refuses them all');
    assert.deepEqual([value(host.prsSaying('two', 5)), value(host.budget())], [[7, 8], { remaining: 9, reset: 1 }]);
  });

  // protects: a fork's pull request taken for the repository's own by the name of its branch
  test(`${label}: a fork's pull request is in neither the repository's own nor its open ones`, () => {
    const w = world();
    const own = w.prs.find((p) => p.number === 7);
    const host = make({ ...w, prs: [...w.prs, { ...own, number: 11, fork: true }, { ...own, number: 12, branch: 'feat/71-other', fork: true }] });
    const listed = (filter) => value(host.prs({ state: 'open', branch: own.branch, ...filter }, ['number'])).map((p) => p.number);
    assert.deepEqual([listed({}), listed({ limit: 1 }), listed({ own: true, limit: 1 }), listed({ own: true, branch: 'feat/71-other' })], [[11, 7], [11], [7], []]);
    assert.deepEqual(value(host.openPrs()).map((p) => p.number).sort(), [7, 9]);
  });

  // protects: [2908-70faee] a release or a tag said to be there, or whole, when it is not
  test(`[2908-70faee] ${label}: releases and tags are read, made, published and downloaded`, (t) => {
    const [from, to, whole] = [folder(t), folder(t), folder(t)];
    const host = make(world());
    fs.writeFileSync(path.join(from, 'notes.txt'), 'notes');
    assert.deepEqual([value(host.tags('v')), value(host.tags('none')), value(host.release('v9'))], [['v1', 'v2'], [], null]);
    const made = value(host.createRelease({ tag: 'v2', title: 'Two', notes: 'n', latest: true, files: [path.join(from, 'notes.txt')] }));
    assert.match(made.url, /v2$/);
    value(host.editRelease('v1', { draft: false, latest: true }));
    const read = ({ tag, draft, immutable, assets, publishedAt }) => [tag, draft, immutable, assets, publishedAt !== null];
    assert.deepEqual(['v1', 'v2'].map((tag) => read(value(host.release(tag)))), [['v1', false, true, ['a.txt', 'b.txt'], true], ['v2', false, true, ['notes.txt'], true]]);
    assert.deepEqual(refusal(host.editRelease('v9', { latest: true })), [false, 'editRelease', false, true], 'no release to edit');
    value(host.download('v1', to, []));
    assert.deepEqual(fs.readdirSync(to), [], 'none named is none');
    value(host.download('v1', to, ['b.txt']));
    assert.deepEqual([fs.readdirSync(to), host.download('v1', folder(t), ['b.txt', 'c.txt']).ok, host.download('v9', to).ok], [['b.txt'], false, false]);
    fs.writeFileSync(path.join(to, 'c.txt'), 'of an earlier release');
    assert.deepEqual([host.download('v1', to, ['a.txt', 'c.txt']).ok, host.download('v1', to, ['b.txt']).ok], [false, false], 'a file from before never stands for one of the release');
    value(host.download('v1', whole));
    assert.deepEqual(fs.readdirSync(whole).sort(), ['a.txt', 'b.txt']);
  });

  // protects: [2908-70faee] what is not there read as empty, or what is there read as gone
  test(`[2908-70faee] ${label}: the repository, its files, commits and branches read, and what is not there is null`, () => {
    const host = make(world());
    assert.deepEqual([value(host.repository()), value(host.account()), value(host.collaborators())], [REPOSITORY, ACCOUNT, ['owner', 'ann']]);
    assert.deepEqual([value(host.commit('refs/tags/v1')), value(host.commit('refs/tags/v9')), value(host.commitChanges(A))], [COMMIT, null, CHANGES]);
    assert.deepEqual([value(host.ahead('main', 'train/1')), value(host.ahead('main', 'none'))], [2, null]);
    assert.deepEqual([value(host.fileAt('docs/a b.md', 'train/1')), value(host.fileAt('none', 'train/1')), value(host.namesAt('docs', 'train/1')), value(host.namesAt('none', 'train/1'))], ['text', null, ['a b.md', 'deep'], null]);
    assert.deepEqual(value(host.pushes('train/1')), [PUSH]);
    value(host.setStatus(A, { context: 'size', state: 'failure', description: 'large' }));
    assert.deepEqual([value(host.statuses(A)), value(host.statuses(B))], [[{ context: 'size', state: 'failure', description: 'large' }], []]);
    assert.equal(value(host.starred()), false);
    value(host.star());
    assert.equal(value(host.starred()), true);
  });

  // protects: [2908-1e0131] a merge whose answer was lost taken for one that did not land
  test(`[2908-1e0131] ${label}: a merge answers in the port's shape, only at the exact head, and a lost answer is indeterminate`, () => {
    const host = make(world());
    assert.deepEqual(refusal(host.merge(9, A)), [false, 'merge', false, true]);
    assert.deepEqual(host.merge(9, C), { ok: true, value: null });
    assert.equal(value(host.pr(9, ['state'])).state, 'MERGED');
    const slow = make(world({ fail: { merge: 'timeout' } }));
    assert.deepEqual(refusal(slow.merge(9, C)), [false, 'merge', true, true]);
  });

  // protects: [2908-3a3a4c] a pull request with no car, or another's, where its branch names it
  test(`[2908-3a3a4c] ${label}: a pull request's car is its branch's, then the first issue it closes`, () => {
    const host = make(world());
    assert.deepEqual([7, 8, 9].map((n) => value(host.carOf(n))), [70, 80, null]);
  });

  // protects: [2908-bdf863] a base or a draft said unchanged after its answer was lost
  test(`[2908-bdf863] ${label}: a pull request's base is changed and its draft ended, and a lost answer is indeterminate`, () => {
    const host = make(world());
    assert.deepEqual([host.setBase(7, 'main'), host.endDraft(7)], [{ ok: true, value: null }, { ok: true, value: null }]);
    assert.deepEqual(value(host.pr(7, ['base', 'draft'])), { base: 'main', draft: false });
    const slow = make(world({ fail: { setBase: 'timeout', endDraft: 'timeout' } }));
    assert.deepEqual([slow.setBase(7, 'main'), slow.endDraft(7)].map(refusal), [[false, 'setBase', true, true], [false, 'endDraft', true, true]]);
  });
}

/** Each operation with the commands it replaces, as its callers write them; `on` names the repository, `at` is it in a path. */
const TODAY = (on, at, dir) => [
  ['pr', [7, ['head']], [['pr', 'view', '7', ...on, '--json', 'headRefOid']]],
  ['prs', [{ state: 'all', branch: 'by-hand', base: 'main', limit: 1 }, ['number', 'state', 'mergeCommit']], [['pr', 'list', ...on, '--head', 'by-hand', '--base', 'main', '--state', 'all', '--limit', '1', '--json', 'number,state,mergeCommit']]],
  ['carOf', [8], [['pr', 'view', '8', ...on, '--json', 'headRefName', '--jq', '.headRefName'], ['pr', 'view', '8', ...on, '--json', 'headRefName,closingIssuesReferences']]],
  ['pr', [7, ['files', 'branch']], [['pr', 'view', '7', ...on, '--json', 'files,headRefName']]],
  ['budget', [], [['api', 'rate_limit']]],
  ['changes', [7], [['api', '--paginate', '--slurp', `${at}/pulls/7/files?per_page=100`]]],
  ['commits', [7], [['api', '--paginate', '--slurp', `${at}/pulls/7/commits?per_page=100`]]],
  ['setBase', [7, 'main'], [['pr', 'edit', '7', ...on, '--base', 'main']]],
  ['endDraft', [7], [['pr', 'ready', '7', ...on]]],
  ['merge', [9, C], [['pr', 'merge', '9', ...on, '--merge', '--match-head-commit', C]]],
  ['openPr', [{ title: 'T (#1)', body: 'Refs #1', branch: 'feat/1-t', base: 'main' }], [['pr', 'create', ...on, '--base', 'main', '--head', 'feat/1-t', '--title', 'T (#1)', '--body', 'Refs #1']]],
  ['comment', [7, 'said'], [['pr', 'comment', '7', ...on, '--body-file', '-']]],
  ['editComment', ['101', 'said'], [['api', '-X', 'PATCH', `${at}/issues/comments/101`, '-f', 'body=said']]],
  ['repository', [], [['api', at]]],
  ['collaborators', [], [['api', `${at}/collaborators`, '--paginate', '--jq', '.[].login']]],
  ['account', [], [['api', 'user']]],
  ['commitChanges', [A], [['api', `${at}/commits/${A}?per_page=100&page=1`]]],
  ['ahead', ['main', 'train/1'], [['api', `${at}/compare/main...train/1`, '--jq', '.ahead_by']]],
  ['fileAt', ['docs/a b.md', 'train/1'], [['api', '-H', 'Accept: application/vnd.github.raw', `${at}/contents/docs/a%20b.md?ref=train/1`]]],
  ['namesAt', ['docs', 'train/1'], [['api', `${at}/contents/docs?ref=train/1`, '--jq', '.[].name']]],
  ['pushes', ['train/1'], [['api', '--paginate', `${at}/activity?ref=refs%2Fheads%2Ftrain%2F1&per_page=100`, '--jq', '.[] | {id, after, at: .timestamp, kind: .activity_type}']]],
  ['statuses', [A], [['api', `${at}/commits/${A}/statuses?per_page=100`]]],
  ['setStatus', [A, { context: 'size', state: 'success', description: 'small' }], [['api', '-X', 'POST', `${at}/statuses/${A}`, '-f', 'state=success', '-f', 'context=size', '-f', 'description=small']]],
  ['tags', ['v'], [['api', '--paginate', `${at}/git/matching-refs/tags/v`, '--jq', '.[].ref']]],
  ['star', [], [['api', '-X', 'PUT', at.replace('repos/', 'user/starred/')]]],
  ['download', ['v1', dir, ['a.txt']], [['release', 'download', 'v1', ...on, '--dir', dir, '--pattern', 'a.txt']]],
  ['createRelease', [{ tag: 'v2', title: 'Two', notes: 'n', latest: false, files: [path.join(dir, 'a.txt')] }], [['release', 'create', 'v2', ...on, '--verify-tag', '--latest=false', '--title', 'Two', '--notes', 'n', path.join(dir, 'a.txt')]]],
  ['editRelease', ['v1', { latest: true }], [['release', 'edit', 'v1', ...on, '--latest']]],
  ['editRelease', ['v1', { draft: false }], [['release', 'edit', 'v1', ...on, '--draft=false']]],
];

// protects: [2908-162de4] a call that changes on GitHub when its caller moves to the port
test("[2908-162de4] each operation's gh argv is its caller's of today, with a repository named and with the worktree's own", (t) => {
  for (const [repo, on, name] of [[REPO, ['--repo', REPO], REPO], [undefined, [], '{owner}/{repo}']]) {
    const dir = folder(t);
    for (const [op, args, argv] of TODAY(on, `repos/${name}`, dir)) {
      const { sh, gh, calls } = simulated(world());
      const own = (cmd, a, opts) => sh(cmd, a.map((x) => x.replace('{owner}/{repo}', REPO)), opts);
      const seen = [];
      const host = githubHost({ sh: (cmd, a, opts) => (seen.push(a), own(cmd, a, opts)), gh: (a) => (seen.push(a), gh(a)), repo });
      value(host[op](...args));
      assert.deepEqual(seen, argv, op);
      assert.equal(calls.length, argv.length);
    }
  }
});

// protects: [2908-162de4] a read of what may not be there sent otherwise than its caller sends it
test('[2908-162de4] the reads that take more fields keep the command of today, and a repository named reaches the registration', () => {
  const sent = (op, args, repo = REPO) => {
    const { sh, gh, calls } = simulated(world());
    githubHost({ sh, gh, repo })[op](...args);
    return calls.map((c) => c.slice(1));
  };
  const [[...said]] = sent('comments', [7]);
  assert.deepEqual([said.slice(0, 4), said.length], [['api', '--paginate', 'repos/o/r/issues/7/comments?per_page=100', '--jq'], 5]);
  assert.deepEqual(sent('commit', ['refs/tags/v1'])[0].slice(0, 3), ['api', 'repos/o/r/commits/refs/tags/v1', '--jq']);
  assert.deepEqual(sent('release', ['v1'])[0].slice(0, 6), ['release', 'view', 'v1', '--repo', REPO, '--json']);
  assert.deepEqual(sent('starred', []), [['api', '/user/starred/o/r'], ['api', 'repos/o/r', '--jq', '.full_name']], 'no star, told apart from no repository');
  assert.match(sent('prsOf', [[7], ['number', 'mergeCommit']])[0].at(-1), /^query=query \{ repository\(owner: "o", name: "r"\) \{ pr7: pullRequest\(number: 7\) \{ number mergeCommit \{ oid \} \} \} \}$/);
  const asked = [];
  const answer = (args) => (args[0] === 'pr' ? { headRefOid: A, headRefName: 'x', baseRefName: 'main' } : { data: {}, workflows: [], workflow_runs: [], total_count: 0 });
  value(githubCi({ sh: (_cmd, args) => (asked.push(args), args.includes('--jq') ? '' : JSON.stringify(answer(args))), repo: REPO }).registration(7, A));
  assert.deepEqual(asked[0].slice(-2), ['--repo', REPO]);
  assert.ok(asked.some((a) => a.includes('owner=o')) && asked.flat().every((a) => !a.includes('{owner}')), 'never the repository the worktree is of');
});

// protects: [2908-3a3a4c] a car said to be none because its links were not given
test('[2908-3a3a4c] with the closing links refused, the branch still gives the car, and a car only they name is refused', () => {
  const host = githubHost({ ...simulated(world({ fail: { links: true } })), repo: REPO });
  assert.equal(value(host.carOf(7)), 70);
  assert.deepEqual([refusal(host.carOf(8)), host.carOf(8).cause.stderr], [[false, 'carOf', false, false], 'GraphQL: API rate limit exceeded']);
});

const over = (answer) => githubHost({ sh: (_cmd, args) => (typeof answer === 'function' ? answer(args) : JSON.stringify(answer)), gh: () => ({ status: 1, stdout: '', stderr: 'release not found' }), repo: REPO });

// protects: a list GitHub cut handed on as the whole, or a repository that does not read taken for an answer
test('on GitHub a list as long as its most is refused, and so is anything of a repository that does not read', () => {
  const file = rawChange(CHANGES[1]);
  assert.match(over([Array(3000).fill(file)]).changes(7).reason, /3000 files of #7 were read, the most GitHub lists/);
  assert.match(over([Array(250).fill(rawCommit(COMMIT))]).commits(7).reason, /250 commits/);
  assert.match(over(Array(10_000).fill({ number: 1 })).prs({ state: 'all' }, ['number']).reason, /10000 pull requests/);
  assert.equal(value(over(Array(10_000).fill({ number: 1 })).prs({ state: 'all', limit: 10_000 }, ['number'])).length, 10_000, 'a cut the caller asked for');
  assert.match(over({ files: Array(100).fill(file) }).commitChanges(A).reason, /3000/);
  const listed = (/** @type {number} */ n) => githubHost({ sh: () => assert.fail('no call of the runner'), gh: () => ({ status: 0, stdout: JSON.stringify(Array(n).fill({ tagName: 'v1' })), stderr: '' }) }).releases(REPO);
  assert.deepEqual([value(listed(999)).length, listed(1000).ok, listed(1000).reason], [999, false, '1000 releases were read, the most GitHub lists: there may be more']);
  const paged = [];
  const old = { context: 'old', state: 'error', description: null };
  const statuses = over((args) => (paged.push(args[1]), JSON.stringify(args[1].endsWith('page=2') ? [old] : Array(100).fill({ context: 'size', state: 'success', description: 'x' }))));
  assert.deepEqual([value(statuses.statuses(A)).map((s) => [s.context, s.state, s.description]), paged.length], [[['size', 'success', 'x'], ['old', 'failure', '']], 2]);
  const away = over(() => {
    throw failed('gh: Not Found (HTTP 404)');
  });
  for (const r of [away.pr(7, ['title']), away.commit(A), away.fileAt('VERSION', 'main'), away.release('v1'), away.starred()]) assert.equal(r.ok, false, r.op);
});

// protects: an answer the port has no word for passed on as one it has
test('on GitHub an answer of another shape is refused, and what it cannot tell is null', () => {
  assert.match(over([[{ ...rawChange(CHANGES[1]), status: 'unchanged' }]]).changes(7).reason, /file status unchanged/);
  assert.match(over({}).pr(7, ['title']).reason, /no title/);
  assert.match(over({}).pr(7, ['size']).reason, /no field size/);
  assert.match(over({}).commitChanges(A).reason, /no list/);
  assert.match(over({ headRefName: 'by-hand' }).carOf(8).reason, /were not read/);
  assert.match(over(() => 'null').ahead('main', 'x').reason, /could not be compared/);
  assert.deepEqual(['openPr', 'comment'].map((op) => refusal(over(() => 'no link')[op]({ title: '' }, ''))), [[false, 'openPr', false, true], [false, 'comment', false, true]]);
  const said = (c) => value(over(() => lines([{ ...rawComment(SAID), ...c }])).comments(7))[0];
  assert.deepEqual(['OWNER', 'COLLABORATOR', 'MEMBER', 'CONTRIBUTOR'].map((association) => said({ association }).standing), ['owner', null, null, 'none']);
  assert.deepEqual([said({ updatedAt: LATER }).edited, said({ updatedAt: LATER, minimized: {} }).edited, said({ author: 'ghost' }).author], [true, null, null]);
  const [seen, unread] = value(githubHost({ ...simulated(world({ fail: { batch: 'FORBIDDEN' } })), repo: REPO }).prsOf([7, 404], ['title']));
  assert.deepEqual([value(seen), unread.ok, unread.reason], [{ title: 'Seven' }, false, 'no #404']);
  const lost = failed('HTTP 502', 'no JSON');
  assert.equal(over(() => { throw lost; }).prsOf([7], ['title']).cause, lost);
});

// protects: a limit that is over shown as one that stands, or a machine with no record read as free of limits
test("on GitHub the limits that stand are the machine's own record of them", (t) => {
  const dir = folder(t);
  fs.mkdirSync(path.join(dir, 'gh-limit'));
  const limit = { host: 'github.com', kind: 'budget', since: AT, tool: 'gate', seen: AT };
  fs.writeFileSync(path.join(dir, 'gh-limit/a.json'), JSON.stringify({ ...limit, resource: 'graphql', until: '2999-01-01T10:30:00Z' }));
  fs.writeFileSync(path.join(dir, 'gh-limit/b.json'), JSON.stringify({ ...limit, resource: 'core', until: AT }));
  const none = () => assert.fail('no call is made');
  assert.deepEqual(value(githubHost({ sh: none, limitDir: dir }).limits()), [{ id: `github.com:graphql:${AT}`, what: 'github.com limits graphql: the hourly GraphQL budget is spent until 10:30 UTC, met by gate', since: AT }]);
  assert.equal(githubHost({ sh: none, limitDir: null }).limits().ok, false);
});

// protects: a pull request read over REST in other words than over GraphQL
test('on GitHub every field of a pull request has a REST form, read alone and in a batch', () => {
  const rest = { number: 7, title: 'Seven', body: null, state: 'closed', draft: false, html_url: 'u', merged_at: LATER, merge_commit_sha: D, created_at: AT, updated_at: LATER, closed_at: LATER, head: { ref: 'x', sha: A }, base: { ref: 'main', sha: B } };
  const fields = ['number', 'title', 'body', 'state', 'draft', 'branch', 'head', 'base', 'baseHead', 'mergeCommit', 'url', 'createdAt', 'updatedAt', 'closedAt', 'mergedAt'];
  const want = { number: 7, title: 'Seven', body: '', state: 'MERGED', draft: false, branch: 'x', head: A, base: 'main', baseHead: B, mergeCommit: D, url: 'u', createdAt: AT, updatedAt: LATER, closedAt: LATER, mergedAt: LATER };
  const batch = (_cmd, _args, { twinOf }) => twinOf().compound(() => JSON.stringify(rest));
  assert.deepEqual(value(value(githubHost({ sh: batch, repo: REPO }).prsOf([7], fields))[0]), want);
  const view = (_cmd, args) => restFallback(args).answer(JSON.stringify(rest));
  assert.deepEqual(value(githubHost({ sh: view, repo: REPO }).pr(7, fields)), want);
});

// protects: a file's text, a comment or a batch's REST form lost between the adapter and the queue's runner
test("on GitHub the queue's own runner keeps a file's spaces, sends a comment's text and reads a batch over REST", () => {
  const pull = { number: 7, title: 'Seven' };
  const queue = (answers) => githubHost({ sh: liveSh({ exec: (_cmd, args, opts) => answers(args, opts), sleep: (ms) => assert.ok(RETRY_WAITS_MS.includes(ms), 'no wait on a limit: REST answers'), log: () => {} }), repo: REPO });
  assert.equal(value(queue(() => '  a:\n    b: 1\n').fileAt('x.yml', 'main')), '  a:\n    b: 1\n');
  const sent = [];
  value(queue((_args, { input }) => (sent.push(input), 'https://code.example/pull/7#issuecomment-1')).comment(7, 'said'));
  assert.deepEqual(sent, ['said']);
  const refused = (readable) => (args) => {
    if (args[1] === 'graphql') throw failed('GraphQL: API rate limit exceeded');
    if (args[1] === 'repos/o/r' && readable) return REPO;
    if (args.includes('repos/o/r/pulls/7') && readable) return JSON.stringify(pull);
    throw failed('gh: Not Found (HTTP 404)');
  };
  assert.deepEqual(value(queue(refused(true)).prsOf([7, 8], ['title'])).map(value), [{ title: 'Seven' }, null]);
  assert.equal(queue(refused(false)).prsOf([7, 8], ['title']).ok, false, 'a repository that does not read has no missing pull requests');
});

// protects: a named repository's workflows left without a REST form, or read from the worktree's repository
test('on GitHub the workflows of a repository named have their REST form, read from that repository', () => {
  const asked = [];
  const answer = /** @type {any} */ (restFallback(workflowsRead(A, 'o', 'r'))).compound((args) => (asked.push(args[1]), JSON.stringify({ truncated: false, tree: [] })));
  assert.deepEqual([asked, JSON.parse(answer)], [[`repos/o/r/git/trees/${A}`], { data: { repository: { object: null } } }]);
});
