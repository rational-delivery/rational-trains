// @ts-check
// A file of its own: one account over the tracker, the code host and each tool that keeps a comment, which no one module's
// test holds (#2962).
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { MARK as REPORT, myReport, postReport } from '../../cloud-reviewer/lib/report-comment.mjs';
import { fakeHost, fakeTracker } from '../../lib/code-host/fake.mjs';
import { ghRun } from '../../lib/code-host/github/gh/run.mjs';
import { portsAt, portsOf, productHost, productRepo, valueOf } from '../../lib/code-host/hosts.mjs';
import { ownComment, putOwnComment } from '../../quality/host.mjs';
import { STATUS_MARK, staleStatus } from '../../quality/ride.mjs';
import { apply, collect, LIST_NAME, madeBefore, MARK as LIST } from '../../train/ambulance.mjs';
import { MARK as SIGNAL, upsertComment } from '../../train/signal-post.mjs';
import { githubApp } from './fixtures/github-app.mjs';

// No board: a board is an extra of one host.
process.env.RT_BOARD_NUMBER = 'none';

const BOT = 'example-trains[bot]';
const NOREPLY = `41+${BOT}@users.noreply.github.com`;
const WEB = `https://github.com/${REPO}`;
/** The factory as an App, on a host that keeps no more of it. */
const APP = Object.freeze({ id: '41', login: BOT, email: NOREPLY, formerly: ['ada', 'bea'] });

/** @param {string} id @param {string} author @param {string} body */
const said = (id, author, body) => ({ id, author, standing: /** @type {const} */ ('owner'), body, url: `${WEB}/issues/7#${id}`, createdAt: '2027-01-01T09:00:00Z', edited: false });
/** @param {ReturnType<typeof said>[]} comments @param {object} [more] */
const trackerWith = (comments, more = {}) => fakeTracker({ account: APP, issues: [{ number: 7, url: `${WEB}/issues/7`, state: 'OPEN', body: '', comments }], ...more });
/** @param {{ calls: unknown[][] }} host */
const writesOf = (host) => host.calls.splice(0).filter(([op]) => /^(?:comment|editComment|deleteComment|createIssue)$/.test(String(op)));

const GH = `const fs = require('node:fs');
const args = process.argv.slice(2).join(' ');
const at = JSON.parse(fs.readFileSync(__filename + '.json', 'utf8'));
fs.appendFileSync(at.log, args + '\\n');
const user = { 'api users/${BOT}': { id: 41, login: '${BOT}', type: 'Bot' }, 'api user': { id: 7, login: 'Ada', type: 'User' } }[args];
if (user) process.stdout.write(JSON.stringify(user));
else process.exitCode = 1;
`;

// protects: a comment kept by a tool that cannot learn who it is, or takes the person's login for the App's own (process)
test("[2962-2ed541] under an App the tracker and the code host answer its account, asked once, and never of a person's endpoint", async (t) => {
  const github = await githubApp(t);
  const [bin, log] = ['bin', 'gh.log'].map((name) => path.join(github.dir, name));
  for (const dir of [bin, github.env.HOME]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(bin, 'gh'), `#!${process.execPath}\n${GH}`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'gh.json'), JSON.stringify({ log }));
  const was = { ...process.env };
  t.after(() => {
    for (const name of Object.keys(process.env)) if (!(name in was)) delete process.env[name];
    Object.assign(process.env, was);
  });
  Object.assign(process.env, github.env, { PATH: `${bin}${path.delimiter}${process.env.PATH}`, RT_OWNERS: 'Ada,bea' });
  const asked = () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);

  const { tracker, codeHost } = portsOf(productRepo());
  assert.deepEqual([tracker.account(), codeHost.account()], [{ ok: true, value: APP }, { ok: true, value: APP }]);
  assert.deepEqual(asked(), [`api users/${BOT}`], 'kept for every later process of the machine');
  assert.equal(JSON.parse(ghRun(['api', 'user'], { as: 'person' })).login, 'Ada', "a person's own call is not answered with it");

  fs.writeFileSync(github.file, JSON.stringify({ ...github.app, slug: 'another' }));
  assert.equal(tracker.account().ok, false);
  assert.equal(asked().at(-1), 'api users/another[bot]', 'an App of another name has its own');
});

// protects: an App's text read as the person's whose login it has, or its own comment not found by its own login (unit)
test('[2962-a7738c] one App is `x[bot]` on an issue, a comment and a Discussion, over GraphQL and REST, and a person called x is not', () => {
  const people = [{ bot: true, want: 'x[bot]' }, { bot: false, want: 'x' }];
  for (const { bot, want } of people) {
    const rest = { login: want, type: bot ? 'Bot' : 'User', node_id: 'U', id: 1 };
    const node = { __typename: bot ? 'Bot' : 'User', login: 'x' };
    const comment = { id: 5, url: `${WEB}/issues/7#issuecomment-5`, html_url: `${WEB}/issues/7#issuecomment-5`, body: 'b', created: 'c', updated: 'c', createdAt: 'c', updatedAt: 'c', association: 'NONE' };
    const spoken = { nodes: [{ id: 'D', url: 'u', body: 'b', createdAt: 'c', authorAssociation: 'NONE', includesCreatedEdit: false, author: node }], pageInfo: { hasNextPage: false } };
    const gh = (/** @type {string[]} */ args) => {
      const line = args.join(' ');
      if (args[0] === 'issue') return JSON.stringify({ url: `${WEB}/issues/7`, author: { is_bot: bot, login: bot ? 'app/x' : 'x' } });
      if (line.includes('discussion(number')) return JSON.stringify([{ data: { repository: { discussion: { comments: spoken } } } }]);
      if (args[1] === 'graphql') return JSON.stringify({ data: { repository: { i7: { author: node } } } });
      if (/\/comments\?/.test(line)) return JSON.stringify(line.includes('author: .user.login') ? { ...comment, author: want } : { ...comment, login: want });
      return JSON.stringify(line.includes('users/') ? { name: null } : { number: 7, html_url: `${WEB}/issues/7`, user: rest });
    };
    const overRest = (/** @type {string[]} */ args, /** @type {string | undefined} */ input) => ghRun(args, { input, run: /** @type {any} */ ((/** @type {string} */ _, /** @type {string[]} */ argv) => gh(argv)), env: { ...process.env, RT_CODE_HOST_TRANSPORT: 'rest' }, limitDir: null, waits: [] });
    for (const run of [gh, overRest]) {
      const { tracker, codeHost } = portsAt(productHost(), REPO, { gh: run });
      const authors = [valueOf(tracker.issue(7, ['author'])), ...valueOf(tracker.issuesOf([7], ['author'])).map(valueOf), ...valueOf(tracker.comments(7)), ...valueOf(codeHost.comments(7)), ...valueOf(tracker.discussionComments(3))].map((r) => r?.author);
      assert.deepEqual(authors, Array(5).fill(want), run === gh ? 'GraphQL' : 'REST');
    }
  }
});

// protects: the old status found again beside the new one, so that each refresh posts one more (unit)
test("[2962-d940a5] a comment an owner's login wrote is superseded once by one that links it, and each later run edits that one", () => {
  const old = said('c1', 'Ada', `${SIGNAL}\nred`);
  const tracker = trackerWith([said('c0', 'eve', `${SIGNAL}\nnot the factory's`), old]);
  const keep = (/** @type {string} */ body) => upsertComment(7, SIGNAL, `${SIGNAL}\n${body}`, { tracker });
  const comments = () => tracker.world.issues[0].comments ?? [];
  assert.deepEqual([keep('red'), writesOf(tracker).length], ['unchanged', 0], 'nothing to say, so nothing is posted');
  assert.deepEqual([keep('green'), keep('green'), keep('red')], ['posted', 'unchanged', 'edited']);
  assert.deepEqual(writesOf(tracker).map(([op, to]) => [op, to]), [['comment', 7], ['editComment', comments()[2].id]]);
  assert.deepEqual([comments().length, comments()[1]], [3, old]);
  assert.equal(comments()[2].body, [SIGNAL, '\nred\n\n<sub>Goes on from [an earlier comment](', old.url, '), written before the factory had an account of its own.</sub>'].join(''), 'the link stays through every edit');

  const ride = trackerWith([said('c1', 'bea', `${STATUS_MARK}\n\nthe ride`)]);
  const mine = () => ownComment(ride, 7, STATUS_MARK);
  putOwnComment(ride, 7, `${STATUS_MARK}\n\nthe ride, on`, mine());
  putOwnComment(ride, 7, staleStatus(String(mine()?.body), 'the data could not be read', '2027-01-01T10:00:00Z'), mine());
  assert.deepEqual(writesOf(ride).map(([op]) => op), ['comment', 'editComment']);
  assert.equal(mine()?.body.match(/Goes on from/g)?.length, 1, 'a body kept from the last one says it once');

  const host = fakeHost(/** @type {any} */ ({ account: APP, prs: [{ number: 7, title: 'a car', branch: 'b', base: 'm', head: 'h', state: 'OPEN', comments: [said('c1', 'ada', `${REPORT} one`)] }] }));
  for (const words of ['two', 'three']) postReport(7, `${REPORT} ${words}`, host);
  assert.deepEqual([writesOf(host).map(([op]) => op), myReport(7, host)?.author], [['comment', 'editComment'], BOT]);
  assert.match(String(myReport(7, host)?.body), /^<!-- car-report --> three\n/);
});

const TRAIN = 960;
const NOW = new Date('2027-01-01T09:00:00Z');
const quiet = { gh: () => assert.fail('no gh'), read: () => [], now: NOW };
/** An Ambulance with two known items, its list collected by Ada's login and part of it ticked. @param {(body: string) => string[]} split */
function listed(split) {
  const train = { number: TRAIN, title: 'Autopilot train: Ambulance 0.5.3', url: `${WEB}/issues/${TRAIN}`, state: /** @type {const} */ ('OPEN'), body: '**Kind:** ambulance\n**Version:** 0.5.3\n**State:** draft\n' };
  const known = { number: 901, title: 'Known issues from train #900 (P3)', url: `${WEB}/issues/901`, state: /** @type {const} */ ('OPEN'), body: '- [ ] the cap rounds down\n- [ ] the flag stays\n' };
  const ada = fakeTracker({ account: { id: '7', login: 'Ada', email: 'a' }, issues: [train, known] });
  collect(TRAIN, { ...quiet, tracker: ada, post: true });
  const body = String(ada.world.issues[0].comments?.[0].body);
  const parts = split(body).map((text, i) => ({ ...said(`old-${i + 1}`, 'Ada', text), url: `${WEB}/issues/${TRAIN}#old-${i + 1}` }));
  const tracker = fakeTracker({ account: APP, issues: [{ ...train, comments: parts }, known] });
  return { tracker, comments: () => tracker.world.issues[0].comments ?? [], list: (o = {}) => collect(TRAIN, { ...quiet, tracker, post: true, ...o }).written };
}
const DROP = (/** @type {string} */ body) => body.replace(/(the flag stays[^]*?) {2}- \[ \] drop:/, '$1  - [x] drop: moot');

// protects: an owner's tick lost with the second part of the old list, or come back from it once it was taken away (unit)
test("[2962-d940a5] the decision list goes on from the one of an owner's login with every tick, and never reads it again", () => {
  const { tracker, comments, list } = listed((body) => {
    const at = body.search(/^- `[^`]*-[^`]*` · .*the flag stays/m);
    assert.ok(at > 0, body);
    return [body.slice(0, at), `${LIST.replace(' -->', ':2 -->')}\n${DROP(body.slice(at))}`];
  });
  const old = structuredClone(comments());
  const own = () => comments().filter((c) => c.author === BOT);

  tracker.world.fail = { editComment: 'error' };
  assert.throws(() => list(), /editComment failed/);
  delete tracker.world.fail;
  assert.match(own()[0].body, /- \[x\] drop: moot/);
  own()[0].body = own()[0].body.replace('- [x] drop: moot', '- [ ] drop:');
  assert.deepEqual(list(), ['part 1 unchanged', 'goes on from 2 of an earlier login'], "this account's own entry wins");
  assert.match(own()[0].body, /\]\([^)]*#old-1\), \[an earlier comment\]\([^)]*#old-2\)/);

  own()[0].body = own()[0].body.replace(/^- `[^`]*` · .*the flag stays[^]*?(?=\n\n)/m, '');
  writesOf(tracker);
  assert.deepEqual([list(), writesOf(tracker).map(([op]) => op)], [['part 1 edited'], ['editComment']]);
  assert.doesNotMatch(own()[0].body, /\[x\]/, 'the old tick is not read again');
  assert.match(own()[0].body, /Goes on from/);
  assert.deepEqual(comments().filter((c) => c.author === 'Ada'), old);
});

// protects: an Ambulance that files its cars a second time after the move to an App (unit)
test("[2962-9e94b8] the Ambulance finds the issue it filed under either account, and files no second one", () => {
  const { tracker, comments } = listed((body) => [body.replace(/(the flag stays[^]*?) {2}- \[ \] backlog/, '$1  - [x] backlog')]);
  const key = /^- `([^`]*)` · .*the flag stays/m.exec(comments()[0].body)?.[1];
  const filed = (/** @type {number} */ number, /** @type {string} */ author, /** @type {string} */ item) => ({ number, title: 't', url: `${WEB}/issues/${number}`, state: /** @type {const} */ ('OPEN'), author, body: `**Back to the backlog**, from ${LIST_NAME} on the Ambulance train #${TRAIN} (\`x\`): a P3.\n\n- \`${item}\` · it\n` });
  tracker.world.issues.push(filed(970, 'ada', String(key)), filed(971, BOT, 'another'), filed(972, 'eve', 'a stranger'));
  assert.deepEqual(madeBefore(TRAIN, { tracker }).map((m) => m.number), [970, 971]);

  const r = apply(TRAIN, { ...quiet, tracker, pace: 0, sleep: () => {}, files: [], systemRepo: null });
  assert.deepEqual([r.failed, r.done.length > 0], [[], true]);
  assert.equal(writesOf(tracker).some(([op]) => op === 'createIssue'), false);
  assert.match(String(comments().find((c) => c.author === BOT)?.body), /\*\*applied:\*\* backlog #970/);
});

// protects: a search by GraphQL's or a comment's form of an App's login, which finds nothing (unit)
test("[2962-9e94b8] a search for an App's issues asks for `app/x`, over REST too, and a person's for the login", () => {
  /** @type {string[]} */
  const asked = [];
  const find = (/** @type {string} */ author, /** @type {'rest' | 'graphql'} */ transport) => {
    const run = (/** @type {string} */ _, /** @type {string[]} */ argv) => (asked.push(decodeURIComponent(argv.join(' '))), argv[0] === 'api' ? 'HTTP/2.0 200 OK\n\n{"incomplete_results":false,"items":[]}' : '[]');
    const gh = (/** @type {string[]} */ args) => ghRun(args, { run: /** @type {any} */ (run), env: { ...process.env, RT_CODE_HOST_TRANSPORT: transport }, limitDir: null, waits: [] });
    return valueOf(portsAt(productHost(), REPO, { gh }).tracker.issues({ state: 'all', author, text: 'a train', limit: 5 }, ['number']));
  };
  for (const author of [BOT, 'ada']) for (const transport of /** @type {const} */ (['graphql', 'rest'])) find(author, transport);
  assert.deepEqual(asked.map((line) => /--author (\S+)|author:(\S+)/.exec(line)?.slice(1).find(Boolean)), ['app/example-trains', 'app/example-trains', 'ada', 'ada']);
  assert.deepEqual(asked.map((line) => line.split(' ')[0]), ['issue', 'api', 'issue', 'api']);
});

// protects: a deployment with no App whose comments change, or that takes another owner's for its own (unit)
test('[2962-92a55a] with no App a person edits their own comment to the very text, and no other owner is asked about', (t) => {
  const was = process.env.RT_OWNERS;
  process.env.RT_OWNERS = 'ada,bea';
  t.after(() => (was === undefined ? delete process.env.RT_OWNERS : (process.env.RT_OWNERS = was)));
  /** @type {[string, string | undefined][]} */
  const asked = [];
  const row = (/** @type {number} */ id, /** @type {string} */ login) => JSON.stringify({ id, url: `${WEB}/issues/7#issuecomment-${id}`, created: 'c', updated: 'c', body: `${SIGNAL}\nred`, login, association: 'OWNER', minimized: null });
  let rows = [row(1, 'bea'), row(2, 'Ada')];
  const gh = (/** @type {string[]} */ args, /** @type {string | undefined} */ input) => {
    asked.push([args.slice(0, 4).join(' '), input]);
    if (args[1] === 'user') return '{"id":7,"login":"Ada","type":"User"}';
    return args[0] === 'issue' ? `${WEB}/issues/7#issuecomment-9\n` : rows.join('\n');
  };
  const { tracker } = portsAt(productHost(), REPO, { gh });
  assert.deepEqual(valueOf(tracker.account()), { id: '7', login: 'Ada', email: '7+Ada@users.noreply.github.com' });
  asked.splice(0);
  const body = `${SIGNAL}\ngreen`;
  const read = [['api user', undefined], [`api --paginate repos/${REPO}/issues/7/comments?per_page=100 --jq`, undefined]];
  assert.equal(upsertComment(7, SIGNAL, body, { tracker }), 'edited');
  assert.deepEqual(asked.splice(0), [...read, [`api -X PATCH repos/${REPO}/issues/comments/2`, JSON.stringify({ body })]]);
  rows = [row(1, 'bea')];
  assert.equal(upsertComment(7, SIGNAL, body, { tracker }), 'posted');
  assert.deepEqual(asked, [...read, ['issue comment 7 --repo', body]]);
});
