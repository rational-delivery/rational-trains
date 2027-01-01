import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ghRun } from '../../lib/code-host/github/gh/run.mjs';
import { restFallback } from '../../lib/code-host/github/gh/twins.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const R = ['--repo', 'o/r'];
const AT = '2026-12-09T15:29:00Z';
const url = (n, kind = 'issues') => `https://github.com/o/r/${kind}/${n}`;
const limit = () => Object.assign(new Error('Command failed'), { stderr: 'gh: You have exceeded a secondary rate limit.' });
const http = (status) => Object.assign(new Error(`HTTP ${status}`), { stderr: `gh: HTTP ${status}` });

const LABELS = ['P1', 'P3', 'epic', 'rational trains/x'].map((name, i) => ({ node_id: `L${i}`, name, color: 'ededed', description: i ? null : 'urgent', default: false }));
const labelled = (...names) => LABELS.filter((l) => names.includes(l.name));
const row = (number, over = {}) => ({ number, title: `Issue ${number}`, body: null, state: 'open', html_url: url(number), created_at: AT, labels: [], milestone: null, ...over });
const shown = (l) => ({ color: 'ededed', description: l.description ?? '', id: l.node_id, name: l.name });

/** GitHub with GraphQL rate limited: REST rows served two a page, each linked to the next, and every write kept. */
function github({ issues = [], milestones = [{ number: 7, title: 'Phase 5' }], search = {}, refuse = (_argv) => null, sets = true } = {}) {
  const calls = /** @type {{ argv: string[], method: string, at: string, body: any }[]} */ ([]);
  const paged = (at, rows, wrap = (x) => x) => {
    const page = Number(/&page=(\d+)$/.exec(at)?.[1] ?? 1);
    const base = at.replace(/&page=\d+$/, '').replace(/^https:\/\/api\.github\.com\//, '');
    const next = rows.length > page * 2 ? `Link: <https://api.github.com/${base}&page=${page + 1}>; rel="next", <https://api.github.com/${base}&page=9>; rel="last"\r\n` : '';
    return `HTTP/2.0 200 OK\nContent-Type: application/json\r\n${next}\r\n${JSON.stringify(wrap(rows.slice(page * 2 - 2, page * 2)))}`;
  };
  const answer = (method, at, body) => {
    const issue = issues.find((i) => new RegExp(`/issues/${i.number}(?:/|$)`).test(at));
    if (at.includes('search/issues?')) return paged(at, issues, (items) => ({ total_count: issues.length, incomplete_results: false, items, ...search }));
    if (at.includes('/labels?')) return paged(at, LABELS);
    if (at.includes('/milestones?')) return paged(at, milestones);
    if (at.includes('/issues?')) return paged(at, issues);
    if (at.includes('/comments?since=')) return '[]';
    if (method === 'GET') return JSON.stringify(issue);
    if (method === 'POST' && at.endsWith('/issues')) return JSON.stringify(row(99, sets ? { labels: labelled(...(body.labels ?? [])), milestone: milestones.find((m) => m.number === body.milestone) ?? null } : {}));
    return JSON.stringify(method === 'PATCH' ? { ...issue, milestone: sets ? { number: body.milestone } : null } : []);
  };
  const run = (_, argv, opts) => {
    if (argv[0] !== 'api') throw limit();
    const method = argv.includes('--method') ? argv[argv.indexOf('--method') + 1] : 'GET';
    const at = /** @type {string} */ (argv.find((a) => /^(?:https:|repos\/|search\/)/.test(a)));
    const body = opts.input === undefined ? undefined : JSON.parse(opts.input);
    calls.push({ argv, method, at, body });
    const error = refuse(argv);
    if (error) throw error;
    return answer(method, at, body);
  };
  const ask = (args, input) => ghRun(args, { input, run, sleep: () => {}, waits: [1], onLimit: () => null });
  return { ask, calls, writes: () => calls.filter((c) => c.method !== 'GET').map((c) => [c.method, c.at, c.body]) };
}

const ISSUES = [
  row(5, { body: 'b', labels: labelled('P1') }),
  row(4, { html_url: url(4, 'pull'), pull_request: {} }),
  row(3, { state: 'closed', labels: labelled('P3') }),
  row(2),
  row(1),
];
const PLAIN = ISSUES.filter((i) => !i.pull_request);

const FULL = [
  { number: 5, title: 'Issue 5', body: 'b', state: 'OPEN', url: url(5), createdAt: AT, labels: [shown(LABELS[0])] },
  { number: 3, title: 'Issue 3', body: '', state: 'CLOSED', url: url(3), createdAt: AT, labels: [shown(LABELS[1])] },
  { number: 2, title: 'Issue 2', body: '', state: 'OPEN', url: url(2), createdAt: AT, labels: [] },
  { number: 1, title: 'Issue 1', body: '', state: 'OPEN', url: url(1), createdAt: AT, labels: [] },
];
const FIELDS = 'number,title,body,state,url,createdAt,labels';
const search = (q) => `search/issues?q=${encodeURIComponent(`${q} type:issue repo:`)}o/r&advanced_search=true&per_page=100`;

/** Every form the system passes: the command, its stdin, what gh prints, and the first list asked for or the writes made. */
const LISTS = [
  { args: ['issue', 'list', ...R, '--state', 'all', '--limit', '500', '--json', FIELDS], out: FULL, at: 'repos/o/r/issues?state=all&per_page=100' },
  { args: ['issue', 'list', '--label', 'P3', '--label', 'epic,P1', '--limit', '2', '--json', 'number'], out: [{ number: 5 }, { number: 3 }], at: 'repos/{owner}/{repo}/issues?state=open&per_page=100&labels=P3%2Cepic%2CP1' },
  { args: ['issue', 'list', ...R, '--state', 'all', '--search', '"Close-out: train #5" in:title', '--limit', '300', '--json', FIELDS], found: PLAIN, out: FULL, at: search('( "Close-out: train #5" in:title )') },
  { args: ['issue', 'list', ...R, '--author', '@me', '--search', '"Ambulance train 5" in:body', '--limit', '3', '--json', 'number'], found: PLAIN, out: [{ number: 5 }, { number: 3 }, { number: 2 }], at: search('( "Ambulance train 5" in:body ) author:@me state:open') },
];
const CREATED = { title: 'T', body: 'from stdin' };
const WRITES = [
  { args: ['issue', 'create', ...R, '--title', 'T', '--body-file', '-'], input: 'from stdin', out: url(99), writes: [['POST', 'repos/o/r/issues', { ...CREATED, labels: [] }]] },
  { args: ['issue', 'create', '--title', 'T', '--label', 'p3', '--label', 'rational trains/x', '--milestone', 'phase 5', '--body-file', '-'], input: 'from stdin', out: url(99), writes: [['POST', 'repos/{owner}/{repo}/issues', { ...CREATED, labels: ['P3', 'rational trains/x'], milestone: 7 }]] },
  { args: ['issue', 'edit', '5', ...R, '--body-file', '-'], input: 'from stdin', out: url(5), writes: [['PATCH', 'repos/o/r/issues/5', { body: 'from stdin' }]] },
  { args: ['issue', 'edit', '4', '--title', 'T', '--body', ''], out: url(4, 'pull'), writes: [['PATCH', 'repos/{owner}/{repo}/issues/4', { title: 'T', body: '' }]] },
  {
    args: ['issue', 'edit', '5', ...R, '--add-label', 'rational trains/x', '--add-label', 'P3', '--milestone', 'Phase 5'],
    out: url(5),
    writes: [['POST', 'repos/o/r/issues/5/labels', { labels: ['rational trains/x', 'P3'] }], ['PATCH', 'repos/o/r/issues/5', { milestone: 7 }]],
  },
  { args: ['issue', 'edit', '5', ...R, '--remove-label', 'epic,p1', '--add-label', 'P3'], out: url(5), writes: [['POST', 'repos/o/r/issues/5/labels', { labels: ['P3'] }], ['DELETE', 'repos/o/r/issues/5/labels/P1', undefined]] },
  { args: ['issue', 'close', '5', ...R, '--reason', 'completed', '--comment', 'Done.'], out: '', writes: [['POST', 'repos/o/r/issues/5/comments', { body: 'Done.' }], ['PATCH', 'repos/o/r/issues/5', { state: 'closed', state_reason: 'completed' }]] },
  { args: ['issue', 'close', '5', '--reason', 'not planned'], out: '', writes: [['PATCH', 'repos/{owner}/{repo}/issues/5', { state: 'closed', state_reason: 'not_planned' }]] },
  { args: ['issue', 'close', '5'], out: '', writes: [['PATCH', 'repos/{owner}/{repo}/issues/5', { state: 'closed' }]] },
  { args: ['issue', 'close', '3', ...R, '--comment', 'Done.'], out: '', writes: [] },
];
const PICKS = [['.[0].url // empty', url(5)], ['.[1].number', '3'], ['.[9].url // empty', ''], ['.[0].labels', JSON.stringify([shown(LABELS[0])])]].map(([jq, out]) => ({ args: ['issue', 'list', '--state', 'all', '--json', 'url,number,labels', '--jq', jq], out }));

// protects: [2291-f8643b] a list, a URL or an issue unlike gh's, from a command answered over REST
test('[2291-f8643b] each command answers over REST what gh prints, and writes what gh writes', () => {
  for (const { args, out, at, found } of LISTS) {
    const g = github({ issues: found ?? ISSUES });
    assert.deepEqual(JSON.parse(g.ask(args)), out, args.join(' '));
    assert.equal(g.calls[0].at, at);
    assert.deepEqual(g.writes(), []);
  }
  for (const { args, out } of PICKS) assert.equal(github({ issues: ISSUES }).ask(args), out, args.join(' '));
  for (const { args, input, out, writes } of WRITES) {
    const g = github({ issues: ISSUES });
    assert.equal(g.ask(args, input), out, args.join(' '));
    assert.deepEqual(g.writes(), writes, args.join(' '));
  }
});

const sources = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory()) return ['test', 'node_modules'].includes(e.name) || e.name.startsWith('.') ? [] : sources(path.join(dir, e.name));
    return e.name.endsWith('.mjs') ? [path.join(dir, e.name)] : [];
  });

// protects: [2291-f8643b] a flag or a field a new caller passes, that no fixture above holds
test('[2291-f8643b] the fixtures pass every flag and field the code passes', () => {
  const asked = (text) => [...text.matchAll(/\['issue', '(list|create|edit|close)'.*/g)].flatMap(([line, verb]) => [...[...line.matchAll(/'(--[a-z-]+)'/g)].map((m) => `${verb} ${m[1]}`), ...(/'--json', '([^']+)'/.exec(line)?.[1].split(',') ?? []).map((field) => `${verb} ${field}`)]);
  const code = new Set(['quality', 'train', 'cloud-reviewer', 'ci', 'lib'].flatMap((dir) => sources(path.join(ROOT, dir))).flatMap((file) => asked(fs.readFileSync(file, 'utf8'))));
  const held = new Set([...LISTS, ...WRITES, ...PICKS].flatMap(({ args }) => [...args.filter((a) => a.startsWith('--')), ...(args.includes('--json') ? args[args.indexOf('--json') + 1].split(',') : [])].map((x) => `${args[1]} ${x}`)));
  assert.ok(code.size > 15, `the search found ${code.size}`);
  assert.deepEqual([...code].filter((x) => !held.has(x)), []);
});

// protects: [2291-4a457b] a command answered with a flag ignored, or with a list, an issue or a label gh would not give
test('[2291-4a457b] a flag, a value or a form with no exact REST answer declines', () => {
  const J = ['--json', 'number'];
  for (const args of [
    ['list'],
    ['list', '--json', 'number,comments'],
    ['list', ...J, '--assignee', 'x'],
    ['list', ...J, '--milestone', 'Phase 5'],
    ['list', ...J, '--web'],
    ['list', ...J, '--state', 'merged'],
    ['list', ...J, '--limit', '0'],
    ['list', ...J, '--author', '@me'],
    ['list', ...J, '--label', 'a"b'],
    ['list', ...J, '--label', ''],
    ['list', ...J, '--repo', 'github.com/o/r'],
    ['list', ...J, '--search', ''],
    ['list', ...J, '--search', 'a', '--label', 'P3'],
    ['list', ...J, '--search', 'a', '--limit', '1001'],
    ['list', ...J, '--search', 'a', '--author', 'x y'],
    ['list', ...J, '--search', 'a sort:updated-desc'],
    ['list', ...J, '--search', 'a is:closed'],
    ['list', ...J, '--search', 'type:pr a'],
    ['list', ...J, '--jq', '.[].number'],
    ['list', ...J, '--jq', '.[0] | .number'],
    ['list', ...J, '--jq', 'length'],
    ['create', '--title', 'T'],
    ['create', '--body', 'b'],
    ['create', '--title', 'T', '--body', 'b', '--assignee', '@me'],
    ['create', '--title', 'T', '--body', 'b', '--body-file', '-'],
    ['create', '--title', 'T', '--body-file', 'draft.md'],
    ['create', '--title', 'T', '--body', 'b', '--milestone', ''],
    ['edit', '5'],
    ['edit', '5', '6', '--body', 'b'],
    ['edit', url(5), '--body', 'b'],
    ['edit', '5', '--title', ''],
    ['edit', '5', '--body', 'b', '--add-assignee', 'x'],
    ['edit', '5', '--remove-milestone'],
    ['edit', '5', '--add-label', 'a,,b'],
    ['close', '5', '--reason', 'duplicate'],
    ['close', '5', '--duplicate-of', '4'],
    ['close'],
    ['reopen', '5'],
    ['delete', '5', '--yes'],
  ]) assert.equal(restFallback(['issue', ...args], 'stdin'), null, args.join(' '));
  assert.equal(restFallback(['issue', 'edit', '5', '--body-file', '-']), null, 'no stdin to read the body from');
  assert.equal(restFallback(['pr', 'close', '5']), null);
});

// protects: [2291-4a457b] a label REST would create, a milestone left out, half a search or a pull request closed as an issue
test('[2291-4a457b] an answer that is not gh\'s declines before anything is written', () => {
  const create = ['issue', 'create', '--title', 'T', '--body', 'b'];
  for (const [args, world] of /** @type {[string[], any][]} */ ([
    [[...create, '--label', 'no such'], {}],
    [[...create, '--milestone', 'no such'], {}],
    [[...create, '--milestone', 'Phase 5'], { milestones: [{ number: 7, title: 'Phase 5' }, { number: 8, title: 'phase 5' }] }],
    [['issue', 'edit', '5', '--remove-label', 'no such'], {}],
    [['issue', 'close', '4'], {}],
    [['issue', 'list', '--search', 'a', '--json', 'number'], { search: { incomplete_results: true } }],
    [['issue', 'list', '--json', 'number', '--jq', '.[0].number.x'], {}],
  ])) {
    const g = github({ issues: ISSUES, ...world });
    assert.throws(() => g.ask(args), /Command failed/, args.join(' '));
    assert.ok(g.calls.length > 0, args.join(' '));
    assert.deepEqual(g.writes(), [], args.join(' '));
  }
});

// protects: an issue made without its labels, reported as made with them
test('a label or a milestone GitHub drops in silence is said, and a failed write is never made again', () => {
  for (const args of [['create', '--title', 'T', '--body', 'b', '--label', 'P3'], ['create', '--title', 'T', '--body', 'b', '--milestone', 'Phase 5'], ['edit', '5', '--milestone', 'Phase 5']]) {
    const g = github({ issues: ISSUES, sets: false });
    assert.throws(() => g.ask(['issue', ...args]), /did not set the labels or the milestone/, args.join(' '));
    assert.equal(g.writes().length, 1);
  }
  for (const error of [http(403), limit()]) {
    const g = github({ issues: ISSUES, refuse: (argv) => (argv.includes('PATCH') ? error : null) });
    assert.throws(() => g.ask(['issue', 'close', '5', '--comment', 'Done.']), (e) => e === error);
    assert.deepEqual(g.writes().map(([method]) => method), ['POST', 'PATCH']);
  }
});
