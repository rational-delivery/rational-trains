// node app-github.mjs <place.json> <gh's arguments>: GitHub as gh reaches it (#2968). It takes
// no login but a token the App's stand-in gave. Each call names the permissions GitHub's documentation asks of an App for it
// (docs.github.com/rest/authentication/permissions-required-for-github-apps): one the token lacks is refused, and both go to the log.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { clockOf, digestOf, grantOf } from '../fixtures/github-app.mjs';

/** @typedef {{ number: number, title: string, body: string, state: string, labels: string[], milestone: string | null, author: string, parent: number | null, createdAt: string, updatedAt: string, closedAt: string | null, edits: { id: string, at: string, by: string, body: string }[] }} Issue */
/** @typedef {{ number: number, title: string, body: string, state: string, branch: string, base: string, author: string, createdAt: string, updatedAt: string, mergedAt: string | null, mergeCommit: string | null, head: string | null, from: string | null }} Pull `head` and `from` are the branches' tips as it was merged */
/** @typedef {{ id: number, number: number, author: string, body: string, createdAt: string, updatedAt: string }} Comment */
/** @typedef {{ owners: string[], next: number, issues: Record<string, Issue>, pulls: Record<string, Pull>, comments: Comment[], checks: Record<string, Record<string, string>>, board: Record<string, string>, refuse: string | null }} State `board` is each issue's Status there, `refuse` the call whose token is taken back as it comes */
/** @typedef {{ state: string, log: string, ledger: { worldFile: string, logFile: string }, bare: string, repo: string, login: string }} Place */

const LEVELS = ['read', 'write'];
/** An organisation's board, with its one field; an option's name is its id. */
const BOARD = Object.freeze({ id: 'PVT_board', number: 4 });
const STATUS_FIELD = Object.freeze({ id: 'PVTSSF_status', name: 'Status', type: 'ProjectV2SingleSelectField', options: ['Todo', 'Done'].map((name) => ({ id: name, name })) });
/** What gh says where no account is signed in, and where one is not taken. */
const NO_LOGIN = 'To get started with GitHub CLI, please run:  gh auth login';
const NOT_TAKEN = 'HTTP 401: Bad credentials (https://api.github.com/)';

/** What ends a call: GitHub's or gh's own refusal. */
const refuse = (/** @type {string} */ why) => {
  throw Object.assign(new Error(why), { refusal: true });
};

/** The store, and what a person does in a browser: `edit` and `comment` are theirs by the login given. @param {Place} place */
export function store({ state: file, ledger }) {
  const read = () => /** @type {State} */ (JSON.parse(fs.readFileSync(file, 'utf8')));
  const now = () => new Date(clockOf(ledger)).toISOString();
  const change = (/** @type {(s: State, at: string) => any} */ fn) => {
    const s = read();
    const made = fn(s, now());
    fs.writeFileSync(`${file}.${process.pid}`, JSON.stringify(s));
    fs.renameSync(`${file}.${process.pid}`, file);
    return made;
  };
  return {
    read, change,
    edit: (/** @type {string} */ by, /** @type {number} */ n, /** @type {string} */ body) => change((s, at) => edited(s, { by, at }, n, { body })),
    comment: (/** @type {string} */ by, /** @type {number} */ n, /** @type {string} */ body) => change((s, at) => commented(s, { by, at }, n, body)),
  };
}

/** @typedef {{ by: string, at: string }} Hand */
/** A body's every edit is kept, the one it was opened with the last of them, as GitHub lists them. @param {State} s @param {Hand} hand @param {number} n @param {Partial<Issue>} more */
function edited(s, { by, at }, n, more) {
  const it = s.issues[n] ?? s.pulls[n] ?? refuse(`GraphQL: Could not resolve to an issue or pull request with the number of ${n}. (repository.issue)`);
  if ('edits' in it && more.body !== undefined && more.body !== it.body) {
    if (!it.edits.length) it.edits.push({ id: `E${n}-0`, at: it.createdAt, by: it.author, body: it.body });
    it.edits.unshift({ id: `E${n}-${it.edits.length}`, at, by, body: more.body });
  }
  Object.assign(it, more, { updatedAt: at });
}

/** @param {State} s @param {Hand} hand @param {number} number @param {string} body */
function commented(s, { by, at }, number, body) {
  const id = 1000 + s.comments.length;
  s.comments.push({ id, number, author: by, body, createdAt: at, updatedAt: at });
  return id;
}

/** GraphQL's words: names, texts, numbers and marks. */
const WORD = /"""([\s\S]*?)"""|"((?:[^"\\]|\\.)*)"|\.\.\.|[$\w]+|[{}():!]/g;
/** @typedef {{ key: string, name: string, args: Record<string, any>, on: string | null, of: Field[] | null }} Field */

/** A query's fields, its variables filled in. @param {string} query @param {Record<string, string>} vars @returns {Field[]} */
function fieldsOf(query, vars) {
  const words = [...query.matchAll(WORD)].map(([word, block, text]) => ({ word, value: block ?? (text === undefined ? undefined : JSON.parse(`"${text}"`)) }));
  let i = 0;
  const is = (/** @type {string} */ w) => words[i]?.value === undefined && words[i]?.word === w;
  const value = () => {
    const { word, value: text } = words[i++];
    if (text !== undefined) return text;
    if (word === '{') return pairs('}');
    return word.startsWith('$') ? vars[word.slice(1)] : /^\d+$/.test(word) ? Number(word) : word;
  };
  const pairs = (/** @type {string} */ end) => {
    /** @type {Record<string, any>} */
    const out = {};
    while (!is(end)) {
      const key = words[i].word;
      i += 2;
      out[key] = value();
    }
    i += 1;
    return out;
  };
  const block = () => {
    /** @type {Field[]} */
    const out = [];
    for (i += 1; !is('}'); ) {
      const on = is('...') ? words[(i += 2)].word : null;
      const key = words[i++].word;
      const name = is(':') ? words[(i += 2) - 1].word : key;
      const args = is('(') ? ((i += 1), pairs(')')) : {};
      out.push({ key, name, args, on, of: is('{') ? block() : null });
    }
    i += 1;
    return out;
  };
  while (!is('{')) i = is('(') ? words.findIndex((w, j) => j > i && w.word === ')') + 1 : i + 1;
  return block();
}

/** The fields asked for off a node, each a value or what makes it from the field's arguments. @param {any} node @param {Field[]} fields @returns {any} */
function selected(node, fields) {
  if (node == null) return null;
  if (Array.isArray(node)) return node.map((n) => selected(n, fields));
  return Object.assign({}, ...fields.map(({ key, name, args, on, of }) => {
    if (on) return on === node.__typename ? selected(node, of ?? []) : {};
    if (!(name in node)) throw new Error(`no field ${name} on ${node.__typename ?? Object.keys(node).slice(0, 4)}`);
    const held = typeof node[name] === 'function' ? node[name](args) : node[name];
    return { [key]: of ? selected(held, of) : held };
  }));
}

const page = (/** @type {any[]} */ nodes) => ({ totalCount: nodes.length, nodes, pageInfo: { hasNextPage: false, endCursor: null } });
/** An account as GraphQL names one, an App by its name without `[bot]`. @param {string} login */
const actor = (login) => ({ __typename: login.endsWith('[bot]') ? 'Bot' : 'User', login: login.replace(/\[bot\]$/, '') });

/**
 * The repository as GraphQL reads it, over the state and the branches git has. @param {Place} place @param {State} s @param {(permission: string, level?: string) => void} need
 */
function graph({ bare, repo }, s, need) {
  const git = (/** @type {string[]} */ ...args) => execFileSync('git', args, { cwd: bare, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const web = `https://github.com/${repo}`;
  const home = { nameWithOwner: repo };
  const tip = (/** @type {string} */ branch) => git('rev-parse', `refs/heads/${branch}`);
  const ends = (/** @type {Pull} */ p) => [p.from ?? tip(p.base), p.head ?? tip(p.branch)];
  const log = (/** @type {string[]} */ ...which) => git('log', '--reverse', '--format=%H%x00%P%x00%cI%x00%aI%x00%an%x00%ae%x00%B%x01', ...which).split('\x01').map((l) => l.trim()).filter(Boolean).map((l) => {
    const [oid, parents, committedDate, authoredDate, name, email, message] = l.split('\0');
    return { oid, parents: parents.split(' ').filter(Boolean), committedDate, authoredDate, name, email, message };
  });
  const commitsOf = (/** @type {Pull} */ p) => log(ends(p).join('..'));
  const commitOf = (/** @type {string} */ sha) => log('-1', sha)[0];
  const changes = (/** @type {string[]} */ ...range) => {
    const kinds = new Map(git('diff', '--no-renames', '--name-status', ...range).split('\n').filter(Boolean).map((l) => /** @type {[string, string]} */ (l.split('\t').reverse())));
    return git('diff', '--no-renames', '--numstat', ...range).split('\n').filter(Boolean).map((l) => l.split('\t')).map(([plus, minus, file]) => ({ path: file, additions: Number(plus), deletions: Number(minus), changeType: { A: 'ADDED', D: 'DELETED' }[kinds.get(file) ?? ''] ?? 'MODIFIED' }));
  };
  const filesOf = (/** @type {Pull} */ p) => changes(ends(p).join('...'));
  /** @param {number | string} n @returns {any} */
  const issue = (n) => {
    need('issues');
    const i = s.issues[n];
    return i && {
      ...i, __typename: 'Issue', id: `I_${n}`, url: `${web}/issues/${n}`, repository: home, author: actor(i.author), lastEditedAt: i.edits[0]?.at ?? null,
      labels: () => page(i.labels.map((name) => ({ name }))), milestone: i.milestone && { title: i.milestone },
      parent: () => (i.parent ? issue(i.parent) : null),
      subIssues: () => page(Object.values(s.issues).filter((c) => c.parent === i.number).map((c) => issue(c.number))),
      userContentEdits: () => page(i.edits.map((e) => ({ id: e.id, editedAt: e.at, updatedAt: e.at, editor: actor(e.by), diff: e.body }))),
      projectItems: () => (need('organization_projects'), page(s.board[n] ? [{ id: `PVTI_${n}`, project: BOARD, fieldValues: () => page([{ __typename: 'ProjectV2ItemFieldSingleSelectValue', optionId: s.board[n], field: { ...STATUS_FIELD, __typename: 'ProjectV2FieldCommon' } }]), fieldValueByName: () => ({ __typename: 'ProjectV2ItemFieldSingleSelectValue', name: s.board[n], optionId: s.board[n], updatedAt: i.updatedAt }) }] : [])),
    };
  };
  /** @param {number | string} n @returns {any} */
  const pull = (n) => {
    need('pull_requests');
    const p = s.pulls[n];
    return p && {
      ...p, __typename: 'PullRequest', id: `PR_${n}`, url: `${web}/pull/${n}`, repository: home, author: actor(p.author), isDraft: false, isCrossRepository: false, closedAt: p.mergedAt, merged: Boolean(p.mergedAt),
      headRefName: p.branch, baseRefName: p.base, headRefOid: () => ends(p)[1], baseRefOid: () => ends(p)[0], mergeCommit: p.mergeCommit && { oid: p.mergeCommit },
      closingIssuesReferences: () => page([...p.body.matchAll(/\bCloses #(\d+)/g)].map((m) => issue(m[1]))),
      files: () => page(filesOf(p)), commits: () => page(commitsOf(p).map((commit) => ({ commit }))),
    };
  };
  /** GitHub's search by the words the adapter writes. @param {string} q */
  const search = (q) => {
    const title = /in:title "([^"]*)"/.exec(q)?.[1].toLowerCase() ?? '';
    return Object.values(s.issues).filter((i) => q.includes(`is:${i.state.toLowerCase()}`) && i.title.toLowerCase().includes(title)).map((i) => issue(i.number)).reverse();
  };
  const object = (/** @type {string} */ expression) => {
    need('contents');
    const [ref, folder] = expression.split(':');
    const names = git('ls-tree', '--name-only', ref, `${folder}/`).split('\n').filter(Boolean);
    return names.length ? { __typename: 'Tree', entries: names.map((file) => ({ name: path.basename(file), path: file, type: 'blob', object: { __typename: 'Blob', text: `${git('show', `${ref}:${file}`)}\n`, isTruncated: false } })) } : null;
  };
  return {
    git, tip, issue, pull, web, commitOf, commitsOf, changes, filesOf, ends,
    root: {
      repository: (/** @type {any} */ a) => (`${a.owner}/${a.name}`.toLowerCase() === repo.toLowerCase() ? { ...home, issue: (/** @type {any} */ of) => issue(of.number), pullRequest: (/** @type {any} */ of) => pull(of.number), issueOrPullRequest: (/** @type {any} */ of) => issue(of.number) ?? pull(of.number), object: (/** @type {any} */ of) => object(of.expression), pullRequests: (/** @type {any} */ of) => page(Object.values(s.pulls).filter((p) => p.base === of.baseRefName && p.state === of.states).map((p) => pull(p.number))) } : null),
      updateProjectV2ItemFieldValue: (/** @type {any} */ { input }) => (need('organization_projects', 'write'), (s.board[input.itemId.slice('PVTI_'.length)] = input.value.singleSelectOptionId), { clientMutationId: null }),
      search: (/** @type {any} */ a) => { const found = search(a.query); return { ...page(found), issueCount: found.length }; },
    },
  };
}

/** gh's `--json` of a node, each list as it prints one. @param {any} node @param {string} keys */
const printed = (node, keys) => Object.fromEntries(keys.split(',').map((k) => {
  const held = typeof node[k] === 'function' ? node[k]({}) : node[k];
  if (held === undefined) throw new Error(`no field ${k}`);
  if (k === 'author') return [k, held.__typename === 'Bot' ? { is_bot: true, login: `app/${held.login}` } : { is_bot: false, login: held.login }];
  return [k, held?.nodes ? held.nodes.map((/** @type {any} */ n) => n.commit ?? n) : held];
}));

const STATUS = Object.freeze({ passed: ['completed', 'success'], failed: ['completed', 'failure'], pending: ['in_progress', null] });

/**
 * GitHub's REST by route: what it answers, its permission asked for first. @param {Place} place @param {State} s @param {ReturnType<typeof graph>} g
 * @param {{ need: (permission: string, level?: string) => void, who: Hand, body: any, query: URLSearchParams }} o @returns {[string, RegExp, (...parts: string[]) => unknown][]}
 */
function routes({ repo }, s, g, { need, who, body, query }) {
  const at = (/** @type {string} */ rest) => new RegExp(`^repos/${repo}${rest}$`);
  const comment = (/** @type {Comment} */ c) => ({ id: c.id, html_url: `${g.web}/${s.pulls[c.number] ? 'pull' : 'issues'}/${c.number}#issuecomment-${c.id}`, body: c.body, user: { login: c.author }, author_association: c.author === s.owners[0] ? 'OWNER' : c.author.endsWith('[bot]') ? 'NONE' : 'COLLABORATOR', created_at: c.createdAt, updated_at: c.updatedAt, minimized: null });
  const held = (/** @type {string} */ id) => s.comments.find((c) => c.id === Number(id)) ?? refuse('gh: Not Found (HTTP 404)');
  const runs = (/** @type {string} */ sha) => Object.entries(s.checks[sha] ?? {});
  const suite = (/** @type {string} */ sha) => 1 + Object.keys(s.checks).indexOf(sha);
  const commit = (/** @type {{ oid: string, parents: string[], committedDate: string, authoredDate: string, name: string, email: string, message: string }} */ c) => ({ sha: c.oid, parents: c.parents.map((sha) => ({ sha })), author: null, commit: { message: c.message, author: { name: c.name, email: c.email, date: c.authoredDate }, committer: { date: c.committedDate } } });
  const file = (/** @type {{ path: string, changeType: string, additions: number, deletions: number }} */ f) => ({ filename: f.path, status: { ADDED: 'added', DELETED: 'removed' }[f.changeType] ?? 'modified', additions: f.additions, deletions: f.deletions });
  return [
    ['GET', /^users\/(.+)$/, (login) => ({ id: 41, login, type: login.endsWith('[bot]') ? 'Bot' : 'Organization' })],
    ['GET', at(''), () => (need('metadata'), { name: repo.split('/')[1], full_name: repo, html_url: g.web, visibility: 'private', owner: { login: repo.split('/')[0], type: 'Organization' } })],
    ['GET', at('/collaborators'), () => (need('metadata'), s.owners.map((login) => ({ login })))],
    ['GET', at('/issues/(\\d+)'), (n) => ({ id: 9000 + Number(g.issue(n).number), number: Number(n) })],
    ['POST', at('/issues/(\\d+)/sub_issues'), (n) => (need('issues', 'write'), edited(s, who, Number(body.sub_issue_id) - 9000, { parent: Number(n) }), {})],
    ['GET', at('/issues/(\\d+)/comments'), (n) => (need(s.pulls[n] ? 'pull_requests' : 'issues'), s.comments.filter((c) => c.number === Number(n)).map(comment))],
    ['PATCH', at('/issues/comments/(\\d+)'), (id) => (need('issues', 'write'), held(id).author === who.by || refuse('gh: Resource not accessible by integration (HTTP 403)'), comment(Object.assign(held(id), { body: body.body, updatedAt: who.at })))],
    ['GET', at('/pulls/(\\d+)/files'), (n) => (g.pull(n), g.filesOf(s.pulls[n]).map(file))],
    ['GET', at('/pulls/(\\d+)/commits'), (n) => (g.pull(n), g.commitsOf(s.pulls[n]).map(commit))],
    ['GET', at('/commits/(\\w+)'), (sha) => (need('contents'), { ...commit(g.commitOf(sha)), files: g.changes(`${sha}^1`, sha).map(file) })],
    ['GET', at('/contents/(.+)'), (name) => (need('contents'), g.git('show', `${query.get('ref')}:${name}`))],
    ['GET', at('/commits/(\\w+)/status'), (sha) => (need('statuses'), { sha, state: 'pending', total_count: 0, statuses: [] })],
    ['GET', at('/commits/(\\w+)/check-runs'), (sha) => (need('checks'), { total_count: runs(sha).length, check_runs: runs(sha).map(([name, state], i) => ({ id: i + 1, name, head_sha: sha, status: STATUS[/** @type {keyof typeof STATUS} */ (state)][0], conclusion: STATUS[/** @type {keyof typeof STATUS} */ (state)][1], check_suite: { id: suite(sha) }, app: { slug: 'github-actions' }, output: { annotations_count: 0 } })) })],
    ['GET', at('/actions/runs'), () => (need('actions'), { total_count: 1, workflow_runs: runs(String(query.get('head_sha'))).slice(0, 1).map(() => ({ id: 1, name: 'ci', workflow_id: 1, path: '.github/workflows/ci.yml', check_suite_id: suite(String(query.get('head_sha'))), run_attempt: 1, status: 'completed', conclusion: 'success' })) })],
    ['GET', at('/actions/workflows'), () => (need('actions'), { total_count: 1, workflows: [{ name: 'ci', path: '.github/workflows/ci.yml', state: 'active' }] })],
  ];
}

/** What a `--jq` of the adapter's gives, by its text. @type {Record<string, (v: any) => string>} */
const JQ = {
  '.id': (v) => String(v.id),
  '.full_name': (v) => v.full_name,
  '.visibility': (v) => v.visibility,
  '.headRefName': (v) => v.headRefName,
  '.headRefOid': (v) => v.headRefOid,
  '.baseRefName': (v) => v.baseRefName,
  '.state': (v) => v.state,
  '.title': (v) => v.title,
  '.mergeCommit.oid': (v) => v.mergeCommit?.oid ?? '',
  '.[].login': (v) => lines(v.map((r) => r.login)),
  '.[] | .filename, (.previous_filename // empty)': (v) => lines(v.map((r) => r.filename)),
  '.[] | {id, url: .html_url, created: .created_at, body, login: .user.login, association: .author_association, updated: .updated_at, minimized}': (v) => lines(v.map((c) => ({ id: c.id, url: c.html_url, created: c.created_at, body: c.body, login: c.user.login, association: c.author_association, updated: c.updated_at, minimized: null }))),
  '.[] | {id, author: .user.login, association: .author_association, body, url: .html_url, createdAt: .created_at, updatedAt: .updated_at, minimized}': (v) => lines(v.map((c) => ({ id: c.id, author: c.user.login, association: c.author_association, body: c.body, url: c.html_url, createdAt: c.created_at, updatedAt: c.updated_at, minimized: null }))),
};
const lines = (/** @type {any[]} */ rows) => rows.map((r) => `${typeof r === 'string' ? r : JSON.stringify(r)}\n`).join('');
/** @param {string} text */
const noJq = (text) => {
  throw new Error(`no --jq ${text}`);
};

/** gh's options by name, the words before them and those it repeats. @param {string[]} args */
function optionsOf(args) {
  const SHORT = { '-f': '--raw-field', '-F': '--field', '-X': '--method', '-q': '--jq', '-R': '--repo', '-H': '--header' };
  const BARE = new Set(['--paginate', '--slurp', '--merge', '--draft']);
  /** @type {string[]} */
  const words = [];
  /** @type {Record<string, string[]>} */
  const given = {};
  for (let i = 0; i < args.length; i += 1) {
    const name = SHORT[/** @type {keyof typeof SHORT} */ (args[i])] ?? args[i];
    if (!name.startsWith('--')) words.push(name);
    else (given[name.slice(2)] ??= []).push(BARE.has(name) ? 'yes' : String(args[(i += 1)]));
  }
  return { words, all: (/** @type {string} */ k) => given[k] ?? [], one: (/** @type {string} */ k) => given[k]?.at(-1) };
}

/** `gh api`: GraphQL, or REST by its route. @param {{ place: Place, s: State, g: ReturnType<typeof graph> }} github @param {string} verb @param {Omit<ReturnType<typeof optionsOf>, 'words'> & { who: Hand, need: (permission: string, level?: string) => void, stdin: () => string, jq: (v: any) => string }} o @returns {string} */
function api({ place, s, g }, verb, { all, one, jq, ...o }) {
  const fields = Object.fromEntries([...all('raw-field'), ...all('field')].map((f) => [f.slice(0, f.indexOf('=')), f.slice(f.indexOf('=') + 1)]));
  if (verb === 'graphql') return JSON.stringify({ data: selected(g.root, fieldsOf(fields.query, fields)) });
  const url = new URL(verb.replace(/^\//, '').replace('{owner}/{repo}', place.repo), 'https://api.github.com/');
  const body = one('input') ? JSON.parse(o.stdin()) : fields;
  const method = one('method') ?? (one('input') || Object.keys(fields).length ? 'POST' : 'GET');
  const route = decodeURIComponent(url.pathname.slice(1));
  for (const [m, shape, made] of routes(place, s, g, { need: o.need, who: o.who, body, query: url.searchParams })) {
    const parts = m === method ? shape.exec(route) : null;
    if (parts) return jq(made(...parts.slice(1)));
  }
  if (/^repos\//.test(route) && !route.startsWith(`repos/${place.repo}`)) refuse('gh: Not Found (HTTP 404)');
  throw new Error(`no route ${method} ${route}`);
}

/** One call answered, as text. @param {Place} place @param {string[]} args @param {() => string} stdin @param {{ state: State, who: Hand, need: (permission: string, level?: string) => void }} o @returns {string} */
function answer(place, args, stdin, { state: s, who, need }) {
  const g = graph(place, s, need);
  const { words, all, one } = optionsOf(args);
  const [noun, verb, n] = words;
  const of = one('repo');
  if (of && of.toLowerCase() !== place.repo.toLowerCase()) refuse('GraphQL: Could not resolve to a Repository. (repository)');
  const text = () => (one('body-file') === '-' ? stdin() : (one('body') ?? ''));
  const jq = (/** @type {any} */ v) => (one('jq') ? (JQ[String(one('jq'))] ?? noJq(String(one('jq'))))(v) : typeof v === 'string' ? v : JSON.stringify(one('slurp') ? [v] : v));
  if (noun === 'api') return api({ place, s, g }, verb, { all, one, who, need, stdin, jq });
  const many = (/** @type {any[]} */ rows) => jq(rows.slice(0, Number(one('limit') ?? 30)).map((r) => printed(r, String(one('json')))));
  const command = {
    'issue view': () => jq(printed(g.issue(n) ?? (s.pulls[n] && g.pull(n)) ?? refuse(`GraphQL: Could not resolve to an issue or pull request with the number of ${n}. (repository.issue)`), String(one('json')))),
    'issue list': () => (need('issues'), many(Object.values(s.issues).reverse().filter((i) => (one('state') === 'all' || i.state === (one('state') ?? 'open').toUpperCase()) && all('label').every((l) => i.labels.includes(l)) && (!one('search') || [i.title, i.body].join('\n').includes(/^"([^"]*)"/.exec(String(one('search')))?.[1] ?? '\0'))).map((i) => g.issue(i.number)))),
    'issue create': () => {
      need('issues', 'write');
      const number = s.next++;
      s.issues[number] = { number, title: String(one('title')), body: text(), state: 'OPEN', labels: all('label'), milestone: one('milestone') ?? null, author: who.by, parent: null, createdAt: who.at, updatedAt: who.at, closedAt: null, edits: [] };
      return `${g.web}/issues/${number}\n`;
    },
    'issue edit': () => {
      need('issues', 'write');
      const labels = s.issues[n].labels.filter((l) => !all('remove-label').join().split(',').includes(l)).concat(all('add-label'));
      edited(s, who, Number(n), { labels, ...(one('title') && { title: one('title') }), ...(one('body-file') && { body: text() }) });
      return '';
    },
    'issue close': () => (need('issues', 'write'), edited(s, who, Number(n), { state: 'CLOSED', closedAt: who.at }), ''),
    'issue pin': () => (need('issues', 'write'), ''),
    'issue comment': () => (need('issues', 'write'), `${g.web}/issues/${n}#issuecomment-${commented(s, who, Number(n), text())}\n`),
    'pr comment': () => (need('pull_requests', 'write'), `${g.web}/pull/${n}#issuecomment-${commented(s, who, Number(n), text())}\n`),
    'pr view': () => jq(printed(g.pull(n) ?? refuse(`GraphQL: Could not resolve to a PullRequest with the number of ${n}. (repository.pullRequest)`), String(one('json')))),
    'pr list': () => (need('pull_requests'), many(Object.values(s.pulls).reverse().filter((p) => (one('state') === 'all' || p.state === (one('state') ?? 'open').toUpperCase()) && (!one('head') || p.branch === one('head')) && (!one('base') || p.base === one('base'))).map((p) => g.pull(p.number)))),
    'pr create': () => {
      need('pull_requests', 'write');
      const [branch, base, number] = [String(one('head')), String(one('base')), s.next++];
      need('contents');
      g.tip(branch);
      s.pulls[number] = { number, title: String(one('title')), body: text(), state: 'OPEN', branch, base, author: who.by, createdAt: who.at, updatedAt: who.at, mergedAt: null, mergeCommit: null, head: null, from: null };
      return `${g.web}/pull/${number}\n`;
    },
    'project view': () => (need('organization_projects'), BOARD.id),
    'project field-list': () => (need('organization_projects'), JSON.stringify({ fields: [STATUS_FIELD] })),
    'project item-add': () => {
      const added = String(/\/issues\/(\d+)$/.exec(String(one('url')))?.[1]);
      need('organization_projects', 'write');
      s.board[added] = 'Todo';
      return `PVTI_${added}\n`;
    },
    'pr edit': () => (need('pull_requests', 'write'), edited(s, who, Number(n), { title: String(one('title')) }), `${g.web}/pull/${n}\n`),
    'pr merge': () => {
      for (const permission of ['pull_requests', 'contents']) need(permission, 'write');
      const p = s.pulls[n];
      const [from, head] = g.ends(p);
      if (p.state !== 'OPEN' || one('match-head-commit') !== head) refuse('GraphQL: Head branch was modified. Review and try the merge again. (mergePullRequest)');
      if (g.filesOf(p).some((f) => f.path.startsWith('.github/workflows/'))) need('workflows', 'write');
      const tree = g.git('merge-tree', '--write-tree', from, head);
      const mergeCommit = g.git('-c', 'user.name=GitHub', '-c', 'user.email=noreply@github.com', 'commit-tree', tree, '-p', from, '-p', head, '-m', `Merge pull request #${n} from ${place.repo.split('/')[0]}/${p.branch}`, '-m', p.title);
      g.git('update-ref', `refs/heads/${p.base}`, mergeCommit, from);
      Object.assign(p, { state: 'MERGED', mergedAt: who.at, updatedAt: who.at, mergeCommit, head, from });
      return '';
    },
  }[`${noun} ${verb}`];
  if (!command) throw new Error('no such command');
  return command();
}

/** @param {Place} place @param {string[]} args @param {string | undefined} token */
function main(place, args, token) {
  const log = (/** @type {object} */ row) => fs.appendFileSync(place.log, `${JSON.stringify({ call: args.join(' ').slice(0, 200), ...row })}\n`);
  const said = (/** @type {string} */ why) => {
    process.stderr.write(`${why}\n`);
    process.exitCode = 1;
  };
  if (!token || args[0] === 'auth') return log({ person: true }), said(NO_LOGIN);
  const all = store(place);
  const before = all.read();
  if (before.refuse && args.join(' ').startsWith(before.refuse)) {
    all.change((s) => void (s.refuse = null));
    const world = JSON.parse(fs.readFileSync(place.ledger.worldFile, 'utf8'));
    fs.writeFileSync(place.ledger.worldFile, JSON.stringify({ ...world, dead: [...world.dead, digestOf(token)] }));
  }
  const grant = grantOf(place.ledger, token);
  if (!grant) return log({ dead: digestOf(token) }), said(NOT_TAKEN);
  const need = (/** @type {string} */ permission, level = 'read') => {
    const lacks = LEVELS.indexOf(grant.permissions[permission]) < LEVELS.indexOf(level);
    log({ permission, level, lacks });
    if (lacks) refuse('gh: Resource not accessible by integration (HTTP 403)');
  };
  const state = structuredClone(before);
  const who = { by: place.login, at: new Date(clockOf(place.ledger)).toISOString() };
  try {
    const out = answer(place, args, () => fs.readFileSync(0, 'utf8'), { state, who, need });
    if (JSON.stringify(state) !== JSON.stringify(before)) all.change((s) => void Object.assign(s, state)), log({ wrote: who.by });
    process.stdout.write(out);
  } catch (error) {
    if (!(/** @type {any} */ (error).refusal)) log({ unanswered: /** @type {Error} */ (error).message, args });
    said(/** @type {Error} */ (error).message);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(JSON.parse(fs.readFileSync(process.argv[2], 'utf8')), process.argv.slice(3), process.env.GH_TOKEN);
