import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { config } from '../../lib/config.mjs';
import { fakeTracker } from '../../lib/code-host/fake.mjs';
import * as board from '../../lib/code-host/github/board.mjs';
import { restFallback } from '../../lib/code-host/github/gh/twins.mjs';
import { githubTracker } from '../../lib/code-host/github/issues.mjs';
import { TRACKER_OPS } from '../../lib/code-host/port.mjs';
import { guarded, readIssue } from '../../lib/issue-guard.mjs';

const REPO = 'owner/name';
const WEB = `https://github.com/${REPO}`;
const LABELS = [{ name: 'P1', color: 'ff0000', description: 'urgent' }];
const MILESTONES = [{ title: 'Phase 1', dueOn: '2026-02-01T00:00:00Z' }, { title: 'Phase 2', dueOn: null }];
const value = (r) => (assert.equal(r.ok, true, r.reason), r.value);
const flag = (args, name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const flags = (args, name) => args.flatMap((a, i) => (a === name ? args[i + 1].split(',') : []));
/** Text as GitHub's search reads it. */
const bare = (text) => text.replace(/\W+/g, ' ').trim();
const failure = (stderr, more = {}) => Object.assign(new Error(`Command failed: gh\n${stderr}`), { stderr, ...more });
const isWrite = (args) => ['create', 'edit', 'close', 'comment', 'pin'].includes(args[1]) || args.includes('-X') || args.some((a) => a.startsWith('query=mutation'));

/** A small GitHub behind `gh`, each call recorded. `rest`: GraphQL is refused, so a query's REST twin answers. `lost`: a write lands and its answer is gone. */
function github({ rest = false, lost = false } = {}) {
  let t = Date.parse('2026-01-01T00:00:00Z');
  const now = () => new Date((t += 1000)).toISOString();
  const issue = (number, title, body, more = {}) => ({ number, title, body, state: 'open', labels: [], milestone: null, author: 'owner', created: now(), updated: now(), closed: null, comments: [], parent: null, repo: REPO, ...more });
  const s = { issues: [issue(1, 'A train', 'the train'), issue(2, 'A car', 'the car'), issue(3, 'Another train', 'marked'), issue(4, 'A pull request', '', { pull: true })], labels: structuredClone(LABELS), discussions: [], comment: 100 };
  const calls = [];
  const web = (i) => `${WEB}/${i.pull ? 'pull' : 'issues'}/${i.number}`;
  const find = (n, pulls = false) => {
    const i = s.issues.find((x) => x.number === Number(n) && (pulls || !x.pull));
    if (!i) throw failure(`GraphQL: Could not resolve to an issue or pull request with the number of ${n}. (repository.issue)`);
    return i;
  };
  const touch = (i, change = {}) => Object.assign(i, change, { updated: now() });
  const names = (i) => i.labels.map((name) => ({ name }));
  const titled = (i) => i.milestone && { title: i.milestone };
  const shown = (i) => ({ number: i.number, title: i.title, body: i.body, state: i.state.toUpperCase(), url: web(i), labels: names(i), milestone: titled(i), author: { login: i.author }, createdAt: i.created, updatedAt: i.updated, closedAt: i.closed });
  const picked = (i, args) => Object.fromEntries(flag(args, '--json').split(',').map((k) => [k, shown(i)[k]]));
  const inRest = (i) => ({ id: 9000 + i.number, number: i.number, title: i.title, body: i.body, state: i.state, html_url: web(i), labels: names(i), milestone: titled(i), created_at: i.created, updated_at: i.updated, closed_at: i.closed, repository_url: `https://api.github.com/repos/${i.repo}`, sub_issues_summary: {}, ...(i.parent ? { parent_issue_url: `https://api.github.com/repos/${s.issues.find((x) => x.number === i.parent).repo}/issues/${i.parent}` } : {}), ...(i.pull ? { pull_request: {} } : {}) });
  const cars = (n) => s.issues.filter((i) => i.parent === Number(n)).sort((a, b) => a.linked - b.linked);
  const said = (i, body) => {
    const [id, at] = [(s.comment += 1), now()];
    i.comments.push({ id, url: `${web(i)}#issuecomment-${id}`, created: at, body, login: 'owner', association: 'OWNER', updated: at, minimized: null });
    return `${web(i)}#issuecomment-${id}\n`;
  };
  const listed = (args) => {
    const words = [...(flag(args, '--search') ?? '').matchAll(/"([^"]*)"/g)].map((m) => m[1]);
    const rows = s.issues.filter((i) => !i.pull && [i.state, 'all'].includes(flag(args, '--state')) && flags(args, '--label').every((l) => i.labels.includes(l)) && [i.author, undefined].includes(flag(args, '--author')) && words.every((w) => bare(`${i.title}\n${i.body}`).includes(bare(w))));
    // A search's best match is no order of theirs: the oldest first here.
    return (words.length ? rows : rows.reverse()).slice(0, Number(flag(args, '--limit'))).map((i) => picked(i, args));
  };
  const ISSUE = {
    view: (args) => JSON.stringify(picked(find(args[2], true), args)),
    list: (args) => JSON.stringify(listed(args)),
    create: (args, input) => (s.issues.push(issue(s.issues.length + 1, flag(args, '--title'), input, { labels: flags(args, '--label'), milestone: flag(args, '--milestone') ?? null })), `${web(s.issues.at(-1))}\n`),
    edit: (args, input) => {
      const i = find(args[2]);
      const labels = [...new Set([...i.labels, ...flags(args, '--add-label')])].filter((l) => !flags(args, '--remove-label').includes(l));
      return (touch(i, { labels, title: flag(args, '--title') ?? i.title, milestone: flag(args, '--milestone') ?? i.milestone, body: args.includes('--body-file') ? input : i.body }), web(i));
    },
    close: (args) => (args.includes('--comment') && said(find(args[2]), flag(args, '--comment')), touch(find(args[2]), { state: 'closed', closed: now() }), ''),
    comment: (args, input) => said(touch(find(args[2])), input),
    pin: (args) => (touch(find(args[2]), { pinned: true }), ''),
  };
  const LABEL = {
    list: (args) => JSON.stringify(s.labels.slice(0, Number(flag(args, '--limit')))),
    create: (args) => (s.labels.push({ name: args[2], color: flag(args, '--color'), description: flag(args, '--description') }), ''),
  };
  const lines = (rows) => rows.map((r) => `${JSON.stringify(r)}\n`).join('');
  const oneComment = ([, id], args, input) => {
    const i = s.issues.find((x) => x.comments.some((c) => c.id === Number(id)));
    if (!i) throw failure('gh: Not Found (HTTP 404)');
    if (args[2] === 'DELETE') return ((i.comments = i.comments.filter((c) => c.id !== Number(id))), '');
    return (Object.assign(i.comments.find((c) => c.id === Number(id)), { body: JSON.parse(input).body, updated: now() }), '{}');
  };
  const API = [
    [/^user$/, () => '{"id":7,"login":"owner"}'],
    [/issues\/comments\/(\d+)$/, oneComment],
    [/issues\/(\d+)\/comments\?/, ([, n]) => lines(find(n).comments)],
    [/issues\/(\d+)\/sub_issues$/, ([, n], args) => (Object.assign(s.issues.find((i) => i.number === Number(flags(args, '-F')[0].split('=')[1]) - 9000), { parent: Number(n), linked: (t += 1) }), touch(find(n)), '{}')],
    [/issues\/(\d+)\/sub_issues\?/, ([, n]) => JSON.stringify([cars(n).map(inRest)])],
    [/issues\/(\d+)$/, ([, n], args) => {
      const i = s.issues.find((x) => x.number === Number(n));
      if (!i) throw failure('gh: Not Found (HTTP 404)');
      return args.includes('--jq') ? `${inRest(i).id}\n` : JSON.stringify(inRest(i));
    }],
    [/milestones\?/, () => lines(MILESTONES)],
  ];
  const repository = (repo, errors = []) => {
    const text = JSON.stringify({ data: { repository: repo }, ...(errors.length ? { errors } : {}) });
    if (errors.length) throw failure(errors.map((e) => e.message).join('\n'), { stdout: text });
    return text;
  };
  const home = (i) => ({ repository: { nameWithOwner: i.repo } });
  const graphqlIssue = (i) => ({ ...shown(i), ...home(i), labels: { nodes: names(i) } });
  const asked = (q) => {
    const found = [...q.matchAll(/(i\d+): issue\(number: (\d+)\)/g)].map(([, alias, n]) => [alias, s.issues.find((i) => i.number === Number(n) && !i.pull)]);
    if (found.length) return repository(Object.fromEntries(found.map(([a, i]) => [a, i ? graphqlIssue(i) : null])), found.filter(([, i]) => !i).map(([a]) => ({ type: 'NOT_FOUND', path: ['repository', a], message: `Could not resolve to an Issue: ${a}` })));
    const one = find(/issue\(number: (\d+)\)/.exec(q)[1]);
    if (q.includes('parent {')) return repository({ issue: { ...home(one), parent: one.parent && { number: one.parent, ...home(find(one.parent)) } } });
    return repository({ issue: { ...shown(one), ...home(one), subIssues: { nodes: cars(one.number).map(graphqlIssue), pageInfo: { hasNextPage: false } } } });
  };
  const discussion = (n) => {
    const d = s.discussions.find((x) => x.number === Number(n));
    if (!d) repository({ discussion: null }, [{ type: 'NOT_FOUND', path: ['repository', 'discussion'], message: `Could not resolve to a Discussion with the number of ${n}.` }]);
    return d;
  };
  const pages = (d) => {
    const cut = d.comments.length ? Array.from({ length: Math.ceil(d.comments.length / 2) }, (_, i) => d.comments.slice(2 * i, 2 * i + 2)) : [[]];
    return JSON.stringify(cut.map((nodes, i) => ({ data: { repository: { discussion: { comments: { nodes, pageInfo: { hasNextPage: i < cut.length - 1, endCursor: `c${i}` } } } } } })));
  };
  const vars = (args) => Object.fromEntries(args.flatMap((a, i) => (['-f', '-F'].includes(a) ? [[args[i + 1].split('=')[0], args[i + 1].slice(args[i + 1].indexOf('=') + 1)]] : [])));
  const MUTATIONS = {
    createDiscussion: (v, input) => {
      const number = 50 + s.discussions.length;
      s.discussions.push({ id: `D_${number}`, number, title: v.title, body: input, url: `${WEB}/discussions/${number}`, updatedAt: now(), comments: [] });
      return { discussion: { id: `D_${number}`, url: `${WEB}/discussions/${number}` } };
    },
    updateDiscussion: (v) => ({ discussion: Object.assign(s.discussions.find((d) => d.id === v.id), { body: v.body }) }),
    addDiscussionComment: (v, input) => {
      const d = s.discussions.find((x) => x.id === v.d);
      const id = `DC_${(s.comment += 1)}`;
      d.comments.push({ id, url: `${d.url}#discussioncomment-${s.comment}`, body: input, createdAt: now(), authorAssociation: 'OWNER', includesCreatedEdit: false, author: { login: 'owner' } });
      return { comment: d.comments.at(-1) };
    },
  };
  const graphql = (args, input) => {
    const v = vars(args);
    const verb = Object.keys(MUTATIONS).find((m) => v.query.startsWith('mutation') && v.query.includes(m));
    if (verb) return JSON.stringify({ data: { [verb]: MUTATIONS[verb](v, input) } });
    if (v.query.includes('discussionCategories')) return repository({ id: 'R_1', discussionCategories: { nodes: [{ id: 'CAT_1', name: 'Reports' }] } });
    if (v.issue) return repository({ issue: { ...shown(find(v.issue)), parent: find(v.issue).parent && shown(find(find(v.issue).parent)) } });
    const n = v.number ?? /discussion\(number: ?(\d+)\)/.exec(v.query)?.[1];
    if (n === undefined) return asked(v.query);
    return args.includes('--slurp') ? pages(discussion(n)) : repository({ discussion: discussion(n) });
  };
  const answer = (args, input, opts) => {
    if (args[0] === 'issue') return ISSUE[args[1]](args, input);
    if (args[0] === 'label') return LABEL[args[1]](args);
    const twin = rest && args[1] === 'graphql' ? opts?.twinOf?.() : null;
    if (twin) return twin.compound((argv) => answer(argv));
    if (args[1] === 'graphql') return graphql(args, input);
    const url = args.find((a) => a === 'user' || a.startsWith('repos/'));
    const [route, fn] = API.find(([re]) => re.test(url)) ?? assert.fail(`gh ${args.join(' ')}`);
    return fn(route.exec(url), args, input);
  };
  const gh = (args, input, opts) => {
    calls.push(input === undefined ? [args] : [args, input]);
    const text = answer(args, input, opts);
    if (lost && isWrite(args)) throw failure('', { code: 'ETIMEDOUT', timedOut: true });
    return text;
  };
  return { s, calls, gh, tracker: githubTracker({ gh, repo: REPO, env: {} }) };
}

const seed = (number, title, body) => ({ number, url: `https://tracker.example/issues/${number}`, title, body, state: 'OPEN', author: 'owner' });
const fake = (more = {}) => fakeTracker({ issues: [seed(1, 'A train', 'the train'), seed(2, 'A car', 'the car'), seed(3, 'Another train', 'marked')], labels: LABELS, milestones: MILESTONES, categories: ['Reports'], ...more });
const BOTH = [['GitHub', () => github().tracker], ['GitHub over REST', () => github({ rest: true }).tracker], ['the fake', () => fake()]];

// protects: a caller moved to the port reading on one host what another never says (unit)
test('[2907-68d1b6] one contract holds on GitHub and on the fake: issues, comments, labels, and a train with its cars', () => {
  for (const [name, made] of BOTH) {
    const t = made();
    const numbers = (filter) => value(t.issues(filter, ['number'])).map((i) => i.number);
    const { number } = value(t.createIssue({ title: 'New #5', body: 'first', labels: ['P1', 'ops'], milestone: 'Phase 1' }));
    assert.deepEqual(value(t.issue(number, ['title', 'body', 'state', 'labels', 'milestone', 'author', 'closedAt'])), { title: 'New #5', body: 'first', state: 'OPEN', labels: ['P1', 'ops'], milestone: 'Phase 1', author: 'owner', closedAt: null }, name);
    value(t.editIssue(number, { title: 'Newer #5', body: 'second', addLabels: ['P3'], removeLabels: ['P1', 'ops'], milestone: 'Phase 2' }));
    assert.deepEqual(value(t.issuesOf([99, number], ['title', 'body', 'labels', 'milestone', 'state', 'closedAt'])), [{ ok: true, value: null }, { ok: true, value: { title: 'Newer #5', body: 'second', labels: ['P3'], milestone: 'Phase 2', state: 'OPEN', closedAt: null } }], name);
    assert.deepEqual([value(t.issuesOf([], ['title'])), value(t.issue(99, ['title']))], [[], null], name);
    assert.deepEqual([{ state: 'open' }, { state: 'open', limit: 1 }, { state: 'open', labels: ['P3'] }, { state: 'all', author: 'owner', title: 'train' }, { state: 'open', text: 'marked' }, { state: 'closed' }].map(numbers), [[number, 3, 2, 1], [number], [number], [3, 1], [3], []], name);

    for (const car of [number, 2]) value(t.link(1, car));
    assert.deepEqual([value(t.carsOf(1, ['number', 'title', 'labels', 'milestone'])), value(t.trainOf(2)), value(t.trainOf(1))], [[{ number, title: 'Newer #5', labels: ['P3'], milestone: 'Phase 2' }, { number: 2, title: 'A car', labels: [], milestone: null }], 1, null], name);
    assert.deepEqual(value(t.withCars(1, ['title', 'body'], ['number', 'state'])), { issue: { title: 'A train', body: 'the train' }, cars: [{ number, state: 'OPEN' }, { number: 2, state: 'OPEN' }] }, name);
    const { body, train } = value(t.carIssue(2));
    assert.deepEqual([body, train, value(t.carIssue(99)), t.withCars(99, ['title'], ['number']).ok], ['the car', { number: 1, body: 'the train' }, null, false], name);
    value(t.link(3, 2));
    assert.deepEqual([value(t.trainOf(2)), value(t.carsOf(1, ['number'])), t.carsOf(99, ['number']).ok, t.trainOf(99).ok], [3, [{ number }], false, false], name);

    const said = value(t.comment(2, 'one'));
    value(t.comment(2, 'two'));
    value(t.editComment(said.id, 'one, edited'));
    assert.deepEqual(value(t.comments(2)).map((c) => [c.author, c.standing, c.body, c.edited]), [['owner', 'owner', 'one, edited', true], ['owner', 'owner', 'two', false]], name);
    assert.deepEqual([value(t.comments(2))[0].id, value(t.comments(2))[0].url], [said.id, said.url], name);
    value(t.deleteComment(said.id));
    value(t.closeIssue(2, 'completed', 'done'));
    value(t.pinIssue(1));
    assert.deepEqual([value(t.comments(2)).map((c) => c.body), value(t.issue(2, ['state'])).state, value(t.comments(1))], [['two', 'done'], 'CLOSED', []], name);

    value(t.createLabel({ name: 'ops', color: '00ff00', description: 'the machine' }));
    assert.deepEqual([value(t.labels()), value(t.milestones()), value(t.account()).login, value(t.identity('@Owner'))], [[...LABELS, { name: 'ops', color: '00ff00', description: 'the machine' }], MILESTONES, 'owner', 'owner'], name);
  }
});

const DISCUSSION = 'query { repository(owner: "owner", name: "name") { discussion(number: 50) { id number title body } } }';
const COMMENTS = 'query($endCursor:String){repository(owner:"owner",name:"name"){discussion(number:50){title url body comments(first:100,after:$endCursor){nodes{id url body createdAt authorAssociation includesCreatedEdit author{__typename login}} pageInfo{hasNextPage endCursor}}}}}';
const CAR = `query($owner: String!, $name: String!, $issue: Int!) {
  repository(owner: $owner, name: $name) { issue(number: $issue) { number url createdAt body parent { number body } } }
}`;
const CATEGORIES = ['api', 'graphql', '-f', 'query=query($o:String!,$r:String!){repository(owner:$o,name:$r){id discussionCategories(first:25){nodes{id name}}}}', '-f', 'o=owner', '-f', 'r=name'];
const JQ = '.[] | {id, url: .html_url, created: .created_at, body, login: .user.login, association: .author_association, updated: .updated_at, minimized}';
const query = (q) => ['api', 'graphql', '-f', `query=${q}`];

/** The tool whose call it was on 2026-12-31, and what was added to it; the operation, what it is given, the calls it makes. */
const CALLS = [
  ['train/render.mjs, with the address', 'issue', [1, ['body']], [[['issue', 'view', '1', '--repo', REPO, '--json', 'body,url']]]],
  ['train/ambulance.mjs readBlockers', 'issues', [{ state: 'open', labels: ['P1'], limit: 100 }, ['number', 'title', 'url', 'createdAt', 'labels']], [[['issue', 'list', '--repo', REPO, '--state', 'open', '--label', 'P1', '--limit', '100', '--json', 'number,title,url,createdAt,labels']]]],
  ['train/ambulance.mjs madeBefore, the title too', 'issues', [{ state: 'all', author: '@me', text: 'Ambulance train 7', limit: 200 }, ['number', 'body']], [[['issue', 'list', '--repo', REPO, '--state', 'all', '--author', '@me', '--search', '"Ambulance train 7" in:title,body', '--limit', '200', '--json', 'number,body,title']]]],
  ['train/ride-check.mjs', 'issues', [{ state: 'all', title: 'Close-out: train #7', limit: 50 }, ['number', 'title', 'state']], [[['issue', 'list', '--repo', REPO, '--state', 'all', '--search', '"Close-out: train #7" in:title', '--limit', '50', '--json', 'number,title,state']]]],
  ['train/signal.mjs readIssues, train/dispatch.mjs', 'issuesOf', [[1, 2, 1], ['number', 'milestone', 'bodyRevision', 'updatedAt']], [[query('query { repository(owner: "owner", name: "name") { i1: issue(number: 1) { number milestone { title } updatedAt } i2: issue(number: 2) { number milestone { title } updatedAt } } }')]]],
  ['train/signal.mjs readTails, with the repositories', 'carsOf', [1, ['number', 'state', 'body', 'bodyRevision']], [[query('query { repository(owner: "owner", name: "name") { issue(number: 1) { repository { nameWithOwner } subIssues(first: 100) { nodes { number state body updatedAt repository { nameWithOwner } } pageInfo { hasNextPage endCursor } } } } }')]]],
  ['quality/project-fields.mjs readTrain', 'withCars', [1, ['title', 'body', 'createdAt'], ['number', 'title', 'state']], [[query('query { repository(owner: "owner", name: "name") { issue(number: 1) { title body createdAt repository { nameWithOwner } subIssues(first: 100) { nodes { number title state repository { nameWithOwner } } pageInfo { hasNextPage endCursor } } } } }')]]],
  ['quality/project-fields.mjs parentOf, with the repositories', 'trainOf', [2], [[query('query { repository(owner: "owner", name: "name") { issue(number: 2) { repository { nameWithOwner } parent { number repository { nameWithOwner } } } } }')]]],
  ['quality/sync.mjs, the repository named', 'carIssue', [2], [[['api', 'graphql', '-f', `query=${CAR}`, '-F', 'owner=owner', '-F', 'name=name', '-F', 'issue=2']]]],
  ['train/ambulance.mjs linkCar', 'link', [1, 2], [[['api', `repos/${REPO}/issues/2`, '--jq', '.id']], [['api', '-X', 'POST', `repos/${REPO}/issues/1/sub_issues`, '-F', 'sub_issue_id=9002', '-F', 'replace_parent=true']]]],
  ['train/ambulance.mjs readComments, with the standing', 'comments', [1], [[['api', '--paginate', `repos/${REPO}/issues/1/comments?per_page=100`, '--jq', JQ]]]],
  ['train/ambulance.mjs collect', 'editComment', ['101', 'b'], [[['api', '-X', 'PATCH', `repos/${REPO}/issues/comments/101`, '--input', '-'], '{"body":"b"}']]],
  ['train/ambulance.mjs collect', 'deleteComment', ['101'], [[['api', '-X', 'DELETE', `repos/${REPO}/issues/comments/101`]]]],
  ['train/say.mjs', 'comment', [1, 'b'], [[['issue', 'comment', '1', '--repo', REPO, '--body-file', '-'], 'b']]],
  ['train/setup/steps/95-proof.mjs, every page', 'milestones', [], [[['api', '--paginate', `repos/${REPO}/milestones?state=open&sort=due_on&direction=asc&per_page=100`, '--jq', '.[] | {title, dueOn: .due_on}']]]],
  ['train/deployment.mjs, with the colour and the words', 'labels', [], [[['label', 'list', '--repo', REPO, '--json', 'name,color,description', '--limit', '1000']]]],
  ['lib/code-host/github/releases.mjs', 'account', [], [[['api', 'user']]]],
  ['train/vulnerability-issue.mjs', 'openIssueWith', ['<!-- mark:1 -->'], [[['issue', 'list', '--repo', REPO, '--state', 'open', '--search', '"mark:1" in:body', '--limit', '1', '--json', 'number,url']]]],
  ['cloud-reviewer/known-issue.mjs', 'createIssue', [{ title: 'T', body: 'b', labels: ['P3'], milestone: 'Phase 1' }], [[['issue', 'create', '--repo', REPO, '--title', 'T', '--label', 'P3', '--milestone', 'Phase 1', '--body-file', '-'], 'b']]],
  ['train/go-record.mjs', 'editIssue', [1, { body: 'b' }], [[['issue', 'edit', '1', '--repo', REPO, '--body-file', '-'], 'b']]],
  ['train/ambulance.mjs apply', 'editIssue', [1, { removeLabels: ['a', 'b'], addLabels: ['P3'] }], [[['issue', 'edit', '1', '--repo', REPO, '--remove-label', 'a,b', '--add-label', 'P3']]]],
  ['train/setup/rehearsal.mjs', 'editIssue', [1, { addLabels: ['a', 'P1'], milestone: 'Phase 1' }], [[['issue', 'edit', '1', '--repo', REPO, '--add-label', 'a', '--add-label', 'P1', '--milestone', 'Phase 1']]]],
  ['quality/prod-verify.mjs', 'closeIssue', [1, 'completed', 'c'], [[['issue', 'close', '1', '--repo', REPO, '--reason', 'completed', '--comment', 'c']]]],
  ['train/ambulance.mjs apply, with no comment', 'closeIssue', [1, 'not planned'], [[['issue', 'close', '1', '--repo', REPO, '--reason', 'not planned']]]],
  ['quality/history.mjs, the repository named', 'pinIssue', [1], [[['issue', 'pin', '1', '--repo', REPO]]]],
  ['quality/history.mjs, the repository named', 'createLabel', [{ name: 'l', color: '5319E7', description: 'd' }], [[['label', 'create', 'l', '--repo', REPO, '--color', '5319E7', '--description', 'd']]]],
  ['train/ops/node/todo-source.mjs', 'discussion', [50], [[[...query('query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){discussion(number:$number){url title body updatedAt}}}'), '-f', 'owner=owner', '-f', 'name=name', '-F', 'number=50']]]],
  ['skills/report-pdf, with who wrote each', 'discussionComments', [50], [[['api', 'graphql', '--paginate', '--slurp', '-f', `query=${COMMENTS}`]]]],
  ['skills/market-evaluation', 'discussionCategories', [], [[CATEGORIES]]],
  ['skills/market-evaluation, skills/train-weekly-report', 'createDiscussion', [{ title: 'T', body: 'b', category: 'Reports' }], [[CATEGORIES], [[...query('mutation($repo:ID!,$cat:ID!,$title:String!,$body:String!){createDiscussion(input:{repositoryId:$repo,categoryId:$cat,title:$title,body:$body}){discussion{id url}}}'), '-f', 'repo=R_1', '-f', 'cat=CAT_1', '-f', 'title=T', '-F', 'body=@-'], 'b']]],
  ['skills/market-evaluation', 'commentDiscussion', [50, 'b'], [[query(DISCUSSION)], [[...query('mutation($d:ID!,$body:String!){addDiscussionComment(input:{discussionId:$d,body:$body}){comment{id url}}}'), '-f', 'd=D_50', '-F', 'body=@-'], 'b']]],
  ['train/grill.mjs subjectStore', 'editDiscussion', [50, 'b'], [[query(DISCUSSION)], [[...query('mutation($id: ID!, $body: String!) { updateDiscussion(input: {discussionId: $id, body: $body}) { discussion { number } } }'), '-f', 'id=D_50', '-f', 'body=b']]]],
];
const ready = (o) => {
  const g = github(o);
  g.s.issues[0].comments.push({ id: 101, url: `${WEB}/issues/1#issuecomment-101`, created: 'c', updated: 'c', body: 'old', login: 'x', association: 'NONE', minimized: null });
  g.s.discussions.push({ id: 'D_50', number: 50, title: 'D', body: 'd', url: `${WEB}/discussions/50`, updatedAt: 'u', comments: [] });
  return g;
};
/** The two port-go-2910.test.mjs holds, one that asks nothing, and one check-decisions-2602.test.mjs holds. */
const ELSEWHERE = ['revisions', 'bodiesAt', 'identity', 'approval'];

// protects: an operation that asks GitHub another way than the tool it takes over from (unit)
test('[2907-70a67f] each operation makes the call it replaces, argument for argument', () => {
  for (const [tool, op, given, expected] of CALLS) {
    const g = ready();
    value(g.tracker[op](...given));
    assert.deepEqual(g.calls, expected, `${op}, ${tool}`);
  }
  assert.deepEqual(TRACKER_OPS.filter((op) => !CALLS.some(([, o]) => o === op)).sort(), [...ELSEWHERE].sort());
  const { tracker, calls } = ready();
  assert.deepEqual([tracker.approval('x').ok, calls], [false, []]);
});

// protects: a train taken for one with no cars, or a write made twice, after GitHub did not answer (unit)
test('[2907-ffed4d] a write whose answer was lost is indeterminate; a read that failed is a refusal, never an empty list', () => {
  const down = githubTracker({ gh: () => { throw failure('HTTP 502: Bad Gateway'); }, repo: REPO, env: {} });
  for (const [, op, given, expected] of CALLS) {
    const writes = expected.some(([args]) => isWrite(args));
    if (writes) {
      const { cause, reason, ...refusal } = ready({ lost: true }).tracker[op](...given);
      assert.deepEqual(refusal, { ok: false, op, timedOut: true, indeterminate: true }, op);
    }
    const failed = down[op](...given);
    assert.deepEqual([failed.ok, failed.indeterminate, 'value' in failed], [false, writes, false], op);
    const poor = fake({ fail: { [op]: 'timeout' } })[op](...given);
    assert.deepEqual([poor.ok, poor.timedOut, poor.indeterminate], [false, true, writes], `the fake's ${op}`);
  }
});

const answering = (text) => githubTracker({ gh: () => text, repo: REPO, env: {} });
test('[2907-ffed4d] an answer that is not whole is refused: nothing, a list at its cap, a page or a field that is not there', () => {
  const NO_LIST = [['issues', [{ state: 'open' }, ['number']]], ['labels', []], ['issue', [1, ['title']]], ['account', []], ['discussion', [5]], ['discussionComments', [5]], ['discussionCategories', []], ['comment', [1, 'b']], ['link', [1, 2]], ['editDiscussion', [5, 'b']]];
  for (const text of ['', '{}', '[]']) for (const [op, given] of NO_LIST) if (!(text === '[]' && ['issues', 'labels'].includes(op))) assert.equal(answering(text)[op](...given).ok, false, `${op}: ${text}`);
  const thousand = JSON.stringify(Array.from({ length: 1000 }, (_, i) => ({ number: i, title: 'a', name: 'a', color: '', description: null })));
  assert.deepEqual([answering(thousand).issues({ state: 'all' }, ['number']).ok, answering(thousand).issues({ state: 'all', title: 'a' }, ['number']).ok, answering(thousand).labels().ok, answering(thousand).issues({ state: 'all', limit: 1000 }, ['number']).ok], [false, false, false, true]);
  assert.match(answering('{"url":"x"}').issue(1, ['bodyRevision']).reason, /no updatedAt/, 'never a revision made up');
  const page = (hasNextPage) => ({ data: { repository: { discussion: { comments: { nodes: [], pageInfo: { hasNextPage } } } } } });
  assert.deepEqual([[page(true)], [page(true), { data: null }], [page(false)]].map((pages) => answering(JSON.stringify(pages)).discussionComments(5).ok), [false, false, true]);
  const apart = (errors) => value(githubTracker({ gh: () => { throw failure('x', { stdout: JSON.stringify({ data: { repository: { i1: { number: 1, milestone: null }, i2: null } }, errors }) }); }, repo: REPO, env: {} }).issuesOf([1, 2], ['number', 'milestone']));
  assert.deepEqual(apart([{ type: 'NOT_FOUND', path: ['repository', 'i2'] }]), [{ ok: true, value: { number: 1, milestone: null } }, { ok: true, value: null }]);
  assert.deepEqual(apart([{ type: 'FORBIDDEN', path: ['repository', 'i1', 'milestone'], message: 'no' }, { type: 'SERVICE_UNAVAILABLE', path: ['repository', 'i2'] }]).map((r) => [r.ok, r.reason]), [[false, '#1 could not be read: no'], [false, '#2 could not be read: SERVICE_UNAVAILABLE']]);
  assert.equal(apart([])[1].ok, false, 'a number left out with no word why');
});

// protects: words found without their punctuation, or a page of the best match, taken for the newest issues that hold them (unit)
test("[2907-68d1b6] on GitHub a pull request is no issue, and a search's answer is checked and cut here", () => {
  const { tracker, s, calls } = github();
  assert.deepEqual([value(tracker.issue(4, ['title'])), value(tracker.issuesOf([4], ['title']))[0].value], [null, null]);
  Object.assign(s.issues[0], { title: 'Close-out: train 1', body: 'say "yes" now' });
  Object.assign(s.issues[1], { title: 'Close-out: train #1' });
  Object.assign(s.issues[2], { title: 'Close-out: train #1, again', author: 'app/helper' });
  const found = (filter) => value(tracker.issues({ state: 'all', ...filter }, ['number', 'author'])).map((i) => [i.number, i.author]);
  calls.splice(0);
  assert.deepEqual(found({ title: 'train #1', limit: 1 }), [[3, 'helper[bot]']]);
  assert.deepEqual(calls.map(([args]) => flag(args, '--limit')), ['1', '1000']);
  assert.deepEqual([found({ title: 'train #1' }), found({ title: 'Close-out', text: 'say "yes" now' })], [[[3, 'helper[bot]'], [2, 'owner']], [[1, 'owner']]]);
});

// protects: an App's text followed as the collaborator's whose login the App is named like (unit)
test('[2955-f41579] an App called like a collaborator has the login of its comments, and no standing of the collaborator', () => {
  const view = { author: { is_bot: true, login: 'app/ada' }, title: 'A bug', body: 'b', url: `${WEB}/issues/5` };
  const comment = { id: 1, url: '', created: 'c', updated: 'c', body: 'c', login: 'ada[bot]', association: 'NONE' };
  const read = readIssue((args) => JSON.stringify(args[0] === 'issue' ? view : comment), REPO, 5);
  assert.match(guarded({ repo: REPO, number: 5, ...read, collaborators: ['ada'] }), /: 2 of 2 parts by a non-collaborator[^]*the issue, by `ada\[bot\]` \(NONE\), not a collaborator/);
  const nodes = { i1: { author: { __typename: 'Bot', login: 'ada' } }, i2: { author: { __typename: 'User', login: 'ada' } }, i3: { author: null } };
  const queries = [];
  const { issuesOf } = githubTracker({ gh: (args) => (queries.push(args[3]), JSON.stringify({ data: { repository: nodes } })), repo: REPO, env: {} });
  assert.deepEqual(value(issuesOf([1, 2, 3], ['author'])).map((r) => value(r).author), ['ada[bot]', 'ada', null]);
  assert.match(queries[0], /author \{ __typename login \}/);
});

// protects: C1 of the review: another repository's issue 2 read as this one's (unit)
test('[2907-68d1b6] a train and a car of two repositories are refused, and a renamed repository is still one', () => {
  for (const rest of [false, true]) {
    const { tracker, s } = github({ rest });
    value(tracker.link(1, 2));
    for (const i of s.issues) i.repo = 'Owner/renamed';
    assert.deepEqual([value(tracker.carsOf(1, ['title'])), value(tracker.trainOf(2))], [[{ title: 'A car' }], 1]);
    s.issues[1].repo = 'owner/other';
    assert.match(tracker.carsOf(1, ['title']).reason, /^owner\/other#2 is of another repository/);
    assert.match(tracker.withCars(1, ['title'], ['number']).reason, /^owner\/other#2 is of another repository/);
    assert.match(tracker.trainOf(2).reason, /^Owner\/renamed#1 is of another repository/);
  }
  const unsaid = answering(JSON.stringify({ data: { repository: { issue: { parent: { number: 1 } } } } }));
  assert.match(unsaid.trainOf(2).reason, /did not say which repository/);
});

test("[2907-68d1b6] a list's revision, milestone and closing time have a REST form too", () => {
  const row = { number: 1, updated_at: 'u', closed_at: null, milestone: { number: 2, title: 'Phase 1', description: null, due_on: null } };
  const twin = restFallback(['issue', 'list', '--repo', REPO, '--state', 'open', '--limit', '1000', '--json', 'number,updatedAt,closedAt,milestone']);
  assert.deepEqual(JSON.parse(twin.compound(() => `HTTP/2.0 200 OK\n\n${JSON.stringify([row])}`)), [{ number: 1, updatedAt: 'u', closedAt: null, milestone: { number: 2, title: 'Phase 1', description: '', dueOn: null } }]);
});

// protects: a deployment with no board, or the system's own repository, asked for the product's (unit)
test('[2907-82e2e5] with no board tracker.board is null and GitHub is asked for none; with one it is the board module', () => {
  const asked = [];
  const at = (repo, number) => githubTracker({ gh: (args) => (asked.push(args), ''), repo, env: { RT_BOARD_NUMBER: number } }).board;
  assert.deepEqual([at(config().repo, 'none'), at(REPO, '2'), fake().board], [null, null, null]);
  assert.equal(at(config().repo, '2'), board);
  assert.deepEqual(asked, []);
});

test('[2907-26364a] a Discussion is made, read with every page of its comments, edited and commented; a tracker with none refuses', () => {
  for (const [name, made] of BOTH) {
    const t = made();
    assert.deepEqual(value(t.discussionCategories()), ['Reports'], name);
    const { number, url } = value(t.createDiscussion({ title: 'Week 1', body: 'first', category: 'Reports' }));
    value(t.editDiscussion(number, 'second'));
    const { updatedAt, ...read } = value(t.discussion(number));
    assert.deepEqual([read, typeof updatedAt], [{ number, title: 'Week 1', body: 'second', url }, 'string'], name);
    assert.deepEqual(value(t.discussionComments(number)), [], name);
    const said = ['a', 'b', 'c'].map((body) => value(t.commentDiscussion(number, body)));
    const comments = value(t.discussionComments(number));
    assert.deepEqual(comments.map((c) => [c.id, c.url, c.author, c.standing, c.body, c.edited]), ['a', 'b', 'c'].map((body, i) => [said[i].id, said[i].url, 'owner', 'owner', body, false]), name);
    assert.deepEqual([value(t.discussion(999)), t.discussionComments(999).ok, t.editDiscussion(999, 'x').ok, t.createDiscussion({ title: '', body: '', category: 'None' }).ok], [null, false, false, false], name);
    assert.notEqual(value(t.comment(1, 'x')).id, said[0].id, `${name}: an issue's comment and a Discussion's never share an id`);
  }
  const ops = TRACKER_OPS.filter((op) => /discussion/i.test(op));
  const none = fake({ lacks: ops });
  assert.deepEqual(ops.map((op) => none[op](1, 'x').reason), Array(6).fill('unsupported'));
});

// protects: a stranger's words followed as the owner's, because GitHub did not say who they are (unit)
test('[2907-6cc994] an author whose standing the host does not give is trusted neither as an owner nor as a collaborator', () => {
  const SAID = [['OWNER', 'owner'], ['COLLABORATOR', 'writer'], ['CONTRIBUTOR', 'none'], ['NONE', 'none'], ['MEMBER', null], ['A_NEW_WORD', null], ['constructor', null], [undefined, null], [null, null]];
  for (const [association, standing] of SAID) {
    const row = { id: 1, url: '', created: 'c', updated: 'u', body: null, login: null, association };
    assert.deepEqual(value(answering(JSON.stringify(row)).comments(1)), [{ id: '1', author: null, standing, body: '', url: '', createdAt: 'c', edited: true }], String(association));
    const nodes = [{ id: 'DC', url: '', body: '', createdAt: 'c', authorAssociation: association, author: null }];
    const [c] = value(answering(JSON.stringify([{ data: { repository: { discussion: { comments: { nodes, pageInfo: { hasNextPage: false } } } } } }])).discussionComments(1));
    assert.deepEqual([c.author, c.standing, c.edited], [null, standing, null], String(association));
    const link = `${WEB}/issues/1#issuecomment-2`;
    assert.equal(value(answering(JSON.stringify({ html_url: link, user: { login: 'x' }, author_association: association, body: 'yes' })).approval(link)).repoOwner, standing === 'owner', String(association));
  }
  const unsaid = { id: 'comment-1', author: 'x', standing: null, body: '', url: '', createdAt: '', edited: null };
  assert.equal(value(fakeTracker({ issues: [{ ...seed(1, '', ''), comments: [unsaid] }] }).comments(1))[0].standing, null);
  const hidden = { id: 1, url: '', created: 'c', updated: 'u', body: '', login: 'x', association: 'NONE', minimized: { reason: 'spam' } };
  assert.equal(value(answering(JSON.stringify(hidden)).comments(1))[0].edited, null, 'hiding a comment moves its time as an edit does');
});

test("[2907-c652d5] in the fake, activity leaves an issue's bodyRevision and an edit of its body moves it, alike in one, many and the cars", () => {
  const t = fake({ cars: { 1: [2] } });
  const read = () => {
    const seen = [value(t.issue(2, ['bodyRevision'])), value(t.issues({ state: 'all', title: 'A car' }, ['bodyRevision']))[0], value(value(t.issuesOf([2], ['bodyRevision']))[0]), value(t.carsOf(1, ['bodyRevision']))[0]].map((i) => i.bodyRevision);
    assert.equal(new Set(seen).size, 1);
    return seen[0];
  };
  const active = () => value(t.issue(2, ['updatedAt'])).updatedAt;
  const [opened, before] = [read(), active()];
  for (const act of [() => t.comment(2, 'x'), () => t.editIssue(2, { addLabels: ['P1'] }), () => t.link(1, 2), () => t.closeIssue(2, 'completed')]) value(act());
  assert.equal(read(), opened);
  assert.notEqual(active(), before);
  value(t.editIssue(2, { body: 'the car, edited' }));
  assert.notEqual(read(), opened);
});
