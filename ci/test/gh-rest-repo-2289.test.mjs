import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { githubHost } from '../../lib/code-host/github/pr.mjs';
import { ghRun } from '../../lib/code-host/github/gh/run.mjs';
import { restFallback } from '../../lib/code-host/github/gh/twins.mjs';
import { resourceOf } from '../../lib/code-host/github/gh/limit.mjs';
import { deleteOf, releasedIn } from '../../train/setup/rehearsal-repos.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const limit = () => Object.assign(new Error('Command failed'), { stderr: 'GraphQL: API rate limit already exceeded for user ID 1.' });
const notFound = () => Object.assign(new Error('Command failed'), { stderr: 'gh: Not Found (HTTP 404)' });

const OWNER = { login: 'o', type: 'User', node_id: 'U_1' };
const repoRow = (name, owner = OWNER) => ({ name, full_name: `${owner.login}/${name}`, html_url: `https://github.com/${owner.login}/${name}`, owner, private: true });
const REPOS = ['r', 'rt-rehearsal-2026-12-19-2', 'paranoid', 'site', 'lab'].map((n) => repoRow(n));
const ACME = { login: 'acme', type: 'Organization', node_id: 'O_1' };
const ORG_REPOS = ['one', 'two', 'three', 'four'].map((n) => repoRow(n, ACME));
const release = (tag, draft = false) => ({ tag_name: tag, draft, name: tag, created_at: '2026-12-20T10:00:00Z' });
const RELEASES = [release('v0.8.8', true), release('v0.8.7.1'), release('v0.8.7'), release('v0.8.6'), release('v0.8.5')];

/** GitHub with GraphQL rate limited and REST answering from fixtures, two rows a page linked to the next; every request kept. */
function github({ viewer = 'o', deleted = 'HTTP 403: Must have admin rights to Repository.' } = {}) {
  const calls = /** @type {{ argv: string[], method: string, at: string, body: any }[]} */ ([]);
  const paged = (at, rows) => {
    const page = Number(/&page=(\d+)$/.exec(at)?.[1] ?? 1);
    const base = at.replace(/&page=\d+$/, '').replace(/^https:\/\/api\.github\.com\//, '');
    const next = rows.length > page * 2 ? `Link: <https://api.github.com/${base}&page=${page + 1}>; rel="next"\r\n` : '';
    return `HTTP/2.0 200 OK\r\nContent-Type: application/json\r\n${next}\r\n${JSON.stringify(rows.slice(page * 2 - 2, page * 2))}`;
  };
  const answer = (method, url, body) => {
    const at = url.replace(/^https:\/\/api\.github\.com\//, '');
    if (method === 'POST' && at === 'user/repos') return JSON.stringify(repoRow(body.name));
    if (at.startsWith('user/repos?affiliation=owner&sort=pushed&direction=desc&per_page=100')) return paged(at, REPOS);
    if (at.startsWith('orgs/acme/repos?type=all&sort=pushed&direction=desc&per_page=100')) return paged(at, ORG_REPOS);
    if (at.startsWith('repos/o/r/releases?per_page=100')) return paged(at, RELEASES);
    if (at === 'user') return viewer;
    const answers = { 'users/o': OWNER, 'users/acme': ACME, 'repos/{owner}/{repo}': REPOS[0], ...Object.fromEntries(REPOS.map((x) => [`repos/${x.full_name}`, x])) };
    if (!Object.hasOwn(answers, at)) throw notFound();
    return JSON.stringify(answers[at]);
  };
  const run = (_, argv, opts) => {
    if (argv[0] === 'repo' && argv[1] === 'delete') throw Object.assign(new Error('Command failed'), { stderr: deleted });
    calls.push({ argv, method: argv.includes('--method') ? argv[argv.indexOf('--method') + 1] : 'GET', at: '', body: opts.input === undefined ? undefined : JSON.parse(opts.input) });
    if (argv[0] !== 'api') throw limit();
    const call = calls.at(-1);
    call.at = /** @type {string} */ (argv.find((a, i) => i > 0 && !a.startsWith('-') && argv[i - 1] !== '--method' && argv[i - 1] !== '--jq'));
    return answer(call.method, call.at, call.body);
  };
  const ask = (args, opts = {}) => ghRun(args, { run, sleep: () => {}, waits: [], onLimit: () => null, ...opts });
  return { ask, calls, graphql: () => calls.filter((c) => c.argv[0] !== 'api').map((c) => c.argv.slice(0, 2).join(' ')) };
}

const CASES = [
  { args: ['repo', 'view', '--json', 'owner,name'], out: '{"name":"r","owner":{"id":"U_1","login":"o"}}' },
  { args: ['repo', 'view', '--json', 'owner,name,url'], out: '{"name":"r","owner":{"id":"U_1","login":"o"},"url":"https://github.com/o/r"}' },
  { args: ['repo', 'view', '--json', 'nameWithOwner'], out: '{"nameWithOwner":"o/r"}' },
  { args: ['repo', 'view', 'o/r', '--json', 'name'], out: '{"name":"r"}' },
  { args: ['repo', 'view', '--json', 'url,owner', '--jq', '.owner.login'], out: 'o' },
  { args: ['repo', 'list', 'o', '--json', 'name', '--limit', '1000'], out: JSON.stringify(REPOS.map((r) => ({ name: r.name }))) },
  { args: ['repo', 'list', 'acme', '--json', 'url,name', '--limit', '3'], out: JSON.stringify(ORG_REPOS.slice(0, 3).map((r) => ({ name: r.name, url: r.html_url }))) },
  { args: ['repo', 'list', 'o', '--json', 'nameWithOwner,owner'], out: JSON.stringify(REPOS.map((r) => ({ nameWithOwner: r.full_name, owner: { id: 'U_1', login: 'o' } }))) },
  { args: ['release', 'list', '--repo', 'o/r', '--json', 'tagName,isDraft', '--limit', '1000'], out: JSON.stringify(RELEASES.map((r) => ({ isDraft: r.draft, tagName: r.tag_name }))) },
  { args: ['release', 'list', '--repo', 'o/r', '--exclude-drafts', '--json', 'tagName', '--limit', '3'], out: '[{"tagName":"v0.8.7.1"},{"tagName":"v0.8.7"},{"tagName":"v0.8.6"}]' },
  { args: ['repo', 'create', 'o/rt-rehearsal-2026-12-20-1', '--private', '--description', 'A rehearsal'], out: 'https://github.com/o/rt-rehearsal-2026-12-20-1', writes: [['POST', 'user/repos', { name: 'rt-rehearsal-2026-12-20-1', description: 'A rehearsal', private: true }]] },
];

// protects: [2289-aa778d] a repository read or listing over REST that prints other than gh, or a creation that lands twice
test('[2289-aa778d] each repo view, repo list, repo create and release list the system sends answers over REST as gh does', () => {
  for (const { args, out, writes = [] } of CASES) {
    const g = github();
    assert.equal(g.ask(args), out, args.join(' '));
    assert.deepEqual(g.graphql(), [args.slice(0, 2).join(' ')], `${args.join(' ')}: GraphQL once, refused`);
    assert.deepEqual(g.calls.filter((c) => c.method !== 'GET').map((c) => [c.method, c.at, c.body]), writes, args.join(' '));
  }
});

/** Each GraphQL-backed repository command the code sends, as `<noun> <verb> <flag or field>`. @param {string} text */
const asked = (text) =>
  [...text.matchAll(/[[(]\s*'(repo|release|label)', '([a-z]+)'[^\])]*[\])]/g)].filter(([, noun, verb]) => resourceOf([noun, verb]) === 'graphql').flatMap(([line, noun, verb]) => [
    ...[...line.matchAll(/'(--?[a-z-]+)'/g)].map((m) => `${noun} ${verb} ${m[1]}`),
    ...(/'--json', '([^']+)'/.exec(line)?.[1].split(',') ?? []).map((field) => `${noun} ${verb} ${field}`),
  ]);

/** @param {string} dir @returns {string[]} */
const sources = (dir) =>
  fs.readdirSync(path.join(ROOT, dir), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.mjs') && !/(?:^|\/)(?:test|node_modules)\//.test(f)).map((f) => path.join(ROOT, dir, f));

// protects: [2289-aa778d] a repository command added to the code that its twin cannot answer, found only under a limit
test('[2289-aa778d] the fixtures pass every flag and field the code passes to a repository command, and label list declines', () => {
  const code = ['train', 'quality', 'lib', 'ci', 'cloud-reviewer'].flatMap(sources).flatMap((f) => asked(fs.readFileSync(f, 'utf8')));
  assert.ok(code.includes('repo view name') && code.includes('release list --exclude-drafts'), 'the scan reads the code');
  const covered = new Set(CASES.flatMap((c) => asked(`[${c.args.map((x) => `'${x}'`).join(', ')}]`)));
  assert.deepEqual([...new Set(code.filter((x) => !x.startsWith('label ') && !covered.has(x)))], []);
  assert.equal(restFallback(['label', 'list', '--repo', 'o/r', '--json', 'name', '--limit', '1000']), null, 'REST does not list labels in their order');
});

test('[2289-aa778d] a repository form the twin cannot answer as gh would declines, before anything is written', () => {
  for (const args of [
    ['repo', 'view', '--json', 'visibility'],
    ['repo', 'view', '--web'],
    ['repo', 'view', 'o/r', '--json', 'name', '--jq', '.[0]'],
    ['repo', 'view', 'not a repo', '--json', 'name'],
    ['repo', 'list', '--json', 'name'],
    ['repo', 'list', 'o', '--json', 'name', '--source'],
    ['repo', 'list', 'o', '--json', 'name', '--jq', '.[].name'],
    ['repo', 'list', 'o', '--json', 'name', '--limit', '0'],
    ['repo', 'create', 'o/n', '--public'],
    ['repo', 'create', 'o/n', '--private', '--clone'],
    ['repo', 'create', 'n', '--private'],
    ['repo', 'delete', 'o/n', '--yes'],
    ['release', 'list', '--json', 'name'],
    ['release', 'view', 'v1'],
  ]) {
    assert.equal(restFallback(args), null, args.join(' '));
  }
  for (const args of [['repo', 'list', 'o', '--json', 'name'], ['repo', 'create', 'o/n', '--private']]) {
    const other = github({ viewer: 'someone-else' });
    assert.throws(() => other.ask(args), /Command failed/, `${args.join(' ')}: another person's repositories are not all REST's to list or make`);
    assert.deepEqual(other.calls.filter((c) => c.method !== 'GET'), [], args.join(' '));
  }
});

const REST = { ...process.env, RT_CODE_HOST_TRANSPORT: 'rest' };

// protects: [2289-aa778d] the rehearsal's discovery, a repository's metadata and the queue's release list stopped by a GraphQL limit
test('[2289-aa778d] the production callers read repositories and releases under rest with no GraphQL call', () => {
  const g = github();
  const io = { gh: (args, input) => g.ask(args, { input, env: REST }) };
  const c = /** @type {any} */ ({ state: { owner: 'o' }, io });
  assert.deepEqual(deleteOf(c, 'rt-rehearsal-2026-12-19-9'), { why: null, text: 'o/rt-rehearsal-2026-12-19-9 is gone from GitHub, deleted by its owner' }, "REST's 404 reads gone");
  assert.match(String(deleteOf(c, 'rt-rehearsal-2026-12-19-2').why), /Must have admin rights.*delete_repo/, 'one still there is left for the owner');
  assert.deepEqual(releasedIn(c, 'o/r'), { versions: ['0.8.7.1', '0.8.7', '0.8.6', '0.8.5'] });
  const ghOnce = (/** @type {string[]} */ args) => ({ status: 0, stdout: g.ask(args, { env: REST }), stderr: '' });
  const host = githubHost({ sh: () => assert.fail('no pull-request call'), gh: ghOnce });
  assert.deepEqual(host.releases('o/r'), { ok: true, value: RELEASES.map((r) => ({ tag: r.tag_name, draft: r.draft })) });
  assert.equal(JSON.parse(g.ask(['repo', 'view', '--json', 'owner,name'], { env: REST })).owner.login, 'o');
  assert.deepEqual(g.graphql(), []);
});
