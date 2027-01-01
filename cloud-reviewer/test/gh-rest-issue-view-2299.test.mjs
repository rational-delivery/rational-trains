import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { ghText } from '../../lib/code-host/github/gh/run.mjs';
import { restFallback } from '../../lib/code-host/github/gh/twins.mjs';

const SYSTEM = path.resolve(import.meta.dirname, '../..');
const ISSUE = 'repos/{owner}/{repo}/issues/12';
const USER = { login: 'ann', id: 7, node_id: 'U_7', type: 'User' };
const BOT = { login: 'helper[bot]', id: 8, node_id: 'BOT_8', type: 'Bot' };
// REST gives an agent's login with no `[bot]`: gh's own as an assignee, another name as an author.
const AGENT = { login: 'Copilot', id: 9, node_id: 'BOT_9', type: 'Bot' };
const GHOST = { login: 'ghost', id: 10137, node_id: 'U_10137', type: 'User' };
const NONE = { total_count: 0, '+1': 0, '-1': 0, laugh: 0, hooray: 0, confused: 0, heart: 0, rocket: 0, eyes: 0 };
const said = (n, user, more = {}) => ({
  id: n,
  node_id: `IC_${n}`,
  html_url: `https://github.com/o/r/issues/12#issuecomment-${n}`,
  user,
  created_at: '2026-12-09T21:32:21Z',
  updated_at: '2026-12-09T21:32:21Z',
  body: `comment ${n}\nits second line`,
  author_association: 'NONE',
  reactions: NONE,
  minimized: null,
  ...more,
});

// The pair below is one issue as each API answers, in the shapes recorded from gh 2.100.0 and GitHub's REST on 2026-12-20.
const REST_ISSUE = {
  node_id: 'I_12',
  number: 12,
  title: 'An issue',
  body: 'the body\n',
  state: 'closed',
  html_url: 'https://github.com/o/r/issues/12',
  user: USER,
  assignees: [USER, AGENT],
  labels: [
    { id: 1, node_id: 'LA_1', name: 'P2', color: 'FBCA04', default: false, description: null },
    { id: 2, node_id: 'LA_2', name: 'R&D', color: '1D76DB', default: false, description: 'Research' },
  ],
  milestone: { id: 5, node_id: 'MI_5', number: 1, title: 'Phase 5', description: null, state: 'open', due_on: '2026-12-21T00:00:00Z' },
  comments: 3,
  created_at: '2026-12-09T21:26:27Z',
  updated_at: '2026-12-20T17:43:14Z',
  closed_at: '2026-12-20T17:43:14Z',
};
const REST_COMMENTS = [
  said(101, USER, { updated_at: '2026-12-20T15:25:38Z', author_association: 'OWNER', reactions: { ...NONE, total_count: 3, eyes: 1, '+1': 2 } }),
  said(102, BOT),
  said(103, GHOST),
];
const ghComment = (n, login, more = {}) => ({
  id: `IC_${n}`,
  author: { login },
  authorAssociation: 'NONE',
  body: `comment ${n}\nits second line`,
  createdAt: '2026-12-09T21:32:21Z',
  includesCreatedEdit: false,
  isMinimized: false,
  minimizedReason: '',
  reactionGroups: [],
  url: `https://github.com/o/r/issues/12#issuecomment-${n}`,
  viewerDidAuthor: false,
  ...more,
});
const GH = {
  assignees: [
    { id: 'U_7', login: 'ann', name: 'Ann A.', databaseId: 7 },
    { id: 'BOT_9', login: 'Copilot', name: '', databaseId: 9 },
  ],
  author: { id: 'U_7', is_bot: false, login: 'ann', name: 'Ann A.' },
  body: 'the body\n',
  closedAt: '2026-12-20T17:43:14Z',
  comments: [
    ghComment(101, 'ann', {
      authorAssociation: 'OWNER',
      includesCreatedEdit: true,
      viewerDidAuthor: true,
      reactionGroups: [
        { content: 'THUMBS_UP', users: { totalCount: 2 } },
        { content: 'EYES', users: { totalCount: 1 } },
      ],
    }),
    ghComment(102, 'helper'),
    ghComment(103, ''),
  ],
  createdAt: '2026-12-09T21:26:27Z',
  labels: [
    { id: 'LA_1', name: 'P2', description: '', color: 'FBCA04' },
    { id: 'LA_2', name: 'R&D', description: 'Research', color: '1D76DB' },
  ],
  milestone: { number: 1, title: 'Phase 5', description: '', dueOn: '2026-12-21T00:00:00Z' },
  number: 12,
  state: 'CLOSED',
  title: 'An issue',
  updatedAt: '2026-12-20T17:43:14Z',
  url: 'https://github.com/o/r/issues/12',
};
// What `gh --jq` prints of the issue above; an expression the code starts to use is recorded here from gh itself.
const GH_JQ = {
  '.body': 'the body',
  '.title': 'An issue',
  '.updatedAt': '2026-12-20T17:43:14Z',
  '.labels[].name': 'P2\nR&D',
  '[.labels[].name]': '["P2","R\\u0026D"]',
};

/** A GitHub whose GraphQL is rate limited and whose REST answers for the issue. */
function github({ issue = REST_ISSUE, comments = REST_COMMENTS } = {}) {
  const calls = /** @type {string[][]} */ ([]);
  const rest = { [ISSUE]: issue, 'users/ann': { login: 'ann', name: 'Ann A.' } };
  const run = (_, argv) => {
    calls.push(argv);
    if (argv[0] !== 'api') throw Object.assign(new Error('Command failed'), { stderr: 'gh: You have exceeded a secondary rate limit.' });
    const asked = argv.slice(1).join(' ').replace('repos/o/r/', 'repos/{owner}/{repo}/');
    if (asked === `--paginate ${ISSUE}/comments?per_page=100 --jq .[]`) return comments.map((c) => `${JSON.stringify(c)}\n`).join('');
    if (asked === 'user --jq .login') return 'ann\n';
    if (!(asked in rest)) throw Object.assign(new Error(`unknown: ${asked}`), { stderr: 'HTTP 404' });
    return JSON.stringify(rest[asked]);
  };
  return { calls, ask: (args) => ghText(args, undefined, { run, waits: [1], sleep: () => {}, onLimit: () => null }) };
}
const view = (json, jq) => ['issue', 'view', '12', '--json', json, ...(jq === undefined ? [] : ['--jq', jq])];

/** The tracker's port, whose callers name the fields (#2907): one call, held with every field the port has. */
const PORT = 'lib/code-host/github/tracker.mjs';
const PORT_FIELDS = 'number,title,body,state,url,labels,milestone,author,createdAt,updatedAt,closedAt';

/** Every `issue view` call in the system's own code, as its fields and jq. */
function requestsInCode() {
  const CALL = /'issue', 'view', [^'\n]+, (?:'--repo', [^'\n]+, )?'--json', '([^'\n]+)'(?:, '--jq', '([^'\n]+)')?\]/g;
  const found = [];
  const unread = [];
  for (const e of fs.readdirSync(SYSTEM, { withFileTypes: true, recursive: true })) {
    const file = path.relative(SYSTEM, path.join(e.parentPath, e.name));
    if (!/\.(?:mjs|js|ts)$/.test(file) || /(?:^|\/)(?:node_modules|tests?|fixtures|\.[^/]+)\//.test(file) || !e.isFile()) continue;
    const text = fs.readFileSync(path.join(SYSTEM, file), 'utf8');
    const calls = file === PORT ? [{ file, json: PORT_FIELDS }] : [...text.matchAll(CALL)].map(([, json, jq]) => ({ file, json, jq }));
    if (calls.length !== [...text.matchAll(/['"`]issue['"`],\s*['"`]view['"`]/g)].length) unread.push(file);
    found.push(...calls);
  }
  return { found, unread };
}

// protects: [2299-fd7648] a caller's `issue view` left waiting out a rate limit, or answered over REST otherwise than by gh
test('[2299-fd7648] every issue view the system makes is answered over REST as gh answers it', () => {
  const { found, unread } = requestsInCode();
  assert.deepEqual(unread, [], 'an issue view this search cannot read');
  assert.ok(found.some((c) => c.file === PORT) && found.length > 1, `the search found ${found.map((c) => c.file).join(', ') || 'nothing'}: the port's own view, and those of the tools not on it yet, are to be there`);
  for (const { file, json, jq } of found) {
    const said = `${file}: --json ${json}${jq ? ` --jq '${jq}'` : ''}`;
    const printed = github().ask(view(json, jq));
    if (jq === undefined) assert.deepEqual(JSON.parse(printed), Object.fromEntries(json.split(',').map((f) => [f, GH[f]])), said);
    else assert.equal(printed, GH_JQ[jq], said);
  }
});

test('every field the twin knows has the shape gh gives it', () => {
  const g = github();
  assert.deepEqual(JSON.parse(g.ask(view(Object.keys(GH).join(',')))), GH);
  assert.deepEqual(JSON.parse(g.ask(['issue', 'view', '12', '-R', 'o/r', '--json=comments'])), { comments: GH.comments });
  const bare = { ...REST_ISSUE, state: 'open', closed_at: null, milestone: null, labels: [], assignees: [], body: null };
  assert.deepEqual(JSON.parse(github({ issue: bare }).ask(view('state,closedAt,milestone,labels,assignees,body'))), { state: 'OPEN', closedAt: null, milestone: null, labels: [], assignees: [], body: '' });
  for (const [user, login] of /** @type {const} */ ([[BOT, 'app/helper'], [GHOST, 'app/']])) {
    assert.deepEqual(JSON.parse(github({ issue: { ...REST_ISSUE, user } }).ask(view('author'))), { author: { is_bot: true, login } });
  }
});

test('an issue with no comments asks for no viewer, and one request answers what the issue itself holds', () => {
  const quiet = github({ comments: [] });
  assert.deepEqual(JSON.parse(quiet.ask(view('comments'))), { comments: [] });
  assert.equal(quiet.calls.length, 3);
  const g = github();
  g.ask(view('body,milestone,updatedAt'));
  assert.deepEqual(g.calls.slice(1), [['api', ISSUE]]);
});

test('a jq path prints what gh prints', () => {
  for (const [json, jq, text] of /** @type {const} */ ([
    ['state', '.title', ''],
    ['milestone', '.milestone.title', 'Phase 5'],
    ['milestone', '.milestone', '{"description":"","dueOn":"2026-12-21T00:00:00Z","number":1,"title":"Phase 5"}'],
    ['labels', '[.labels[]]', '[{"color":"FBCA04","description":"","id":"LA_1","name":"P2"},{"color":"1D76DB","description":"Research","id":"LA_2","name":"R\\u0026D"}]'],
    ['comments', '.comments[].author.login', 'ann\nhelper'],
    ['comments', '[.comments[].nothing]', '[null,null,null]'],
  ])) {
    assert.equal(github().ask(view(json, jq)), text, jq);
  }
  const bare = github({ issue: { ...REST_ISSUE, labels: [], milestone: null } });
  assert.equal(bare.ask(view('labels', '[.labels[].name]')), '[]');
  assert.equal(bare.ask(view('labels', '.labels[].name')), '');
  assert.equal(bare.ask(view('milestone', '.milestone.title')), '');
});

// protects: [2299-139c0b] an answer gh would not give, taken as gh's
test('[2299-139c0b] a command the twin cannot answer faithfully is declined', () => {
  for (const args of [
    ['issue', 'view', '12'],
    view('body,reactionGroups'),
    view('stateReason'),
    view('constructor'),
    view('labels', '.labels[0]'),
    view('labels', '.labels[].name | length'),
    view('labels', '[.labels[].name] | join(",")'),
    view('labels', '[.labels[].name'),
    view('labels', '[]'),
    view('body', '.'),
    view('body', '.body..x'),
    ['issue', 'view', 'https://github.com/o/r/issues/12', '--json', 'body'],
    ['issue', 'view', '12', '--json', 'body', '--repo', 'not a repo'],
    ['issue', 'view', '12', '--json', 'comments', '--comments'],
    ['issue', 'view', '12', '--json', 'body', '--body', 'a'],
  ]) {
    assert.equal(restFallback(args, 'stdin'), null, args.join(' '));
  }
});

test("[2299-139c0b] an answer REST cannot give as gh would leaves the command to gh's wait", () => {
  const hidden = [said(101, USER), said(102, USER, { minimized: { reason: 'spam' } })];
  for (const [about, g, args] of /** @type {const} */ ([
    ['a pull request', github({ issue: { ...REST_ISSUE, pull_request: {} } }), view('state')],
    ['a pull request and its comments', github({ issue: { ...REST_ISSUE, pull_request: {} } }), view('comments')],
    ['a hidden comment', github({ comments: hidden }), view('comments')],
    ['an agent among the commenters', github({ comments: [said(101, AGENT)] }), view('comments')],
    ['an agent as the author', github({ issue: { ...REST_ISSUE, user: AGENT } }), view('author')],
    ['a list indexed by name', github(), view('labels', '.labels.name')],
    ['a string indexed by name', github(), view('title', '.title.length')],
    ['a string run over', github(), view('title', '.title[]')],
    ['null run over', github(), view('title', '.labels[].name')],
  ])) {
    assert.throws(() => g.ask(args), /Command failed/, about);
    assert.equal(g.calls.at(-1)[0], 'issue', `${about}: gh is asked again`);
  }
  const { minimized, ...old } = said(101, USER);
  assert.throws(() => github({ comments: [old] }).ask(view('comments')), /no comment's minimized/, 'a missing key is never read as a value');
});
