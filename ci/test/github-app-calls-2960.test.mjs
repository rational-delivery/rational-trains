// @ts-check
// Every gh call of the factory as its GitHub App (#2960), through the real runners: the stand-in gh keeps the names of its
// environment and the digest of its token, never the token.
import { NAMES_ENV, REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { openAlerts } from '../../lib/code-host/github/advisories.mjs';
import { isBoardCall, repoOfCall } from '../../lib/code-host/github/gh/calls.mjs';
import { limitRecords, standingLimits } from '../../lib/code-host/github/gh/limit.mjs';
import { ghRun } from '../../lib/code-host/github/gh/run.mjs';
import { portsOf, productRepo } from '../../lib/code-host/hosts.mjs';
import { runner } from '../../lib/command-result.mjs';
import { ENV_FILE } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { hostWords } from '../../train/heartbeat.mjs';
import { readTodo } from '../../train/ops/node/todo-source.mjs';
import { ghVia } from '../../train/plan-check.mjs';
import { publisherOn } from '../../train/release-artifact.mjs';
import { liveSh } from '../../train/release-queue.mjs';
import { githubLogin } from '../../train/say.mjs';
import { ALL, githubApp, LATE } from './fixtures/github-app.mjs';
import { copySystem } from './fixtures/product.mjs';

const OTHER = 'someone/else';
const BOT = 'example-trains[bot]';
const [PERSONS, PERSONS_TOO, CARS] = ['the-persons-own', 'the-persons-other', 'a-cars-own-'.repeat(4).replaceAll('-', '_')];
const HOST = path.join(systemRoot(), 'train/host.mjs');
const REFUSED = 'HTTP 401: Bad credentials (https://api.github.com/graphql)\nTry authenticating with:  gh auth login';
const LIMITED = 'HTTP 403: API rate limit exceeded (https://api.github.com/repos/x)';
const digestOf = (/** @type {string} */ token) => crypto.createHash('sha256').update(token).digest('hex');

const GH = `const fs = require('node:fs'), { createHash } = require('node:crypto'), { LOG, ANSWERS } = JSON.parse(fs.readFileSync(__filename + '.json', 'utf8'));
const queue = JSON.parse(fs.readFileSync(ANSWERS, 'utf8')), { out = '{}', err = '' } = queue.shift() ?? {};
fs.writeFileSync(ANSWERS, JSON.stringify(queue));
const held = Object.fromEntries(['GH_TOKEN', 'GITHUB_TOKEN'].filter((n) => n in process.env).map((n) => [n, createHash('sha256').update(process.env[n]).digest('hex')]));
fs.appendFileSync(LOG, JSON.stringify({ args: process.argv.slice(2), names: Object.keys(process.env).sort(), held }) + '\\n');
process.stdout.write(out);
process.stderr.write(err);
process.exitCode = err ? 1 : 0;
`;

/**
 * The App, a person signed in by two variables, and a gh that answers in turn, `{}` once it has no more. `env` has the App,
 * `without` has none; `calls` are those since the last time it was asked.
 * @param {import('node:test').TestContext} t @param {Parameters<typeof githubApp>[1]} [world]
 */
async function stand(t, world) {
  const github = await githubApp(t, world);
  const [bin, LOG, ANSWERS] = ['bin', 'gh.jsonl', 'gh-answers.json'].map((name) => path.join(github.dir, name));
  for (const dir of [bin, github.env.HOME]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(bin, 'gh'), `#!${process.execPath}\n${GH}`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'gh.json'), JSON.stringify({ LOG, ANSWERS }));
  const answers = (/** @type {{ out?: string, err?: string }[]} */ ...queue) => fs.writeFileSync(ANSWERS, JSON.stringify(queue));
  answers();
  const { GH_REPO: _, GH_HOST: __, ...rest } = github.env;
  const env = { ...rest, PATH: `${bin}${path.delimiter}${process.env.PATH}`, GH_TOKEN: PERSONS, GITHUB_TOKEN: PERSONS_TOO };
  const { RT_GITHUB_APP_FILE: ___, ...without } = env;
  let read = 0;
  const calls = () => {
    const all = fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
    const since = all.slice(read);
    read = all.length;
    return since;
  };
  const known = new Map([[PERSONS, 'person'], [PERSONS_TOO, 'person'], [CARS, 'car']].map(([token, who]) => [digestOf(token), who]));
  const whoOf = (/** @type {string | undefined} */ digest) => (digest === undefined ? 'nobody' : (known.get(digest) ?? (github.asks().some((r) => r.gave === digest) ? 'app' : 'unknown')));
  /** Whose token each call since carried. */
  const who = () => calls().map((c) => whoOf(c.held.GH_TOKEN) + (c.held.GITHUB_TOKEN ? ` and ${whoOf(c.held.GITHUB_TOKEN)}` : ''));
  return { github, env, without, answers, calls, who, whoOf };
}

/** This process's environment for the runners that take none. @param {import('node:test').TestContext} t @param {Record<string, string | undefined>} env */
function living(t, env) {
  const was = { ...process.env };
  const become = (/** @type {Record<string, string | undefined>} */ next) => {
    for (const name of Object.keys(process.env)) if (next[name] === undefined) delete process.env[name];
    Object.assign(process.env, next);
  };
  become(env);
  t.after(() => become(was));
}

/** @type {Record<string, (repo: string) => unknown>} */
const RUNNERS = {
  'the ports': (repo) => portsOf({ ...productRepo(), owner: repo.split('/')[0], name: repo.split('/')[1] }).tracker.issue(5, ['title']),
  'the queue': (repo) => liveSh({ waits: [] })('gh', ['pr', 'view', '5', '--repo', repo, '--json', 'title']),
  'the dispatcher': (repo) => ghVia('gh', runner)(['issue', 'view', '5', '--repo', repo, '--json', 'title']),
  'train/host.mjs': (repo) => spawnSync(process.execPath, [HOST, 'issue', 'view', '5', '-R', repo]),
  'the to-do reader': (repo) => readTodo(`https://github.com/${repo}/discussions/7`),
};

// protects: a runner whose calls go out as the person, or that hands the App's token to another repository's call (process)
test("[2960-dfc37b] each runner's call carries the App's token for the product's repository, and another's stays the person's", async (t) => {
  const { env, who } = await stand(t);
  living(t, env);
  for (const [name, call] of Object.entries(RUNNERS)) {
    await call(REPO);
    assert.deepEqual(who(), ['app'], name);
    await call(OTHER);
    assert.deepEqual(who(), ['person and person'], name);
  }
  ghRun(['issue', 'view', '5'], { as: 'person' });
  assert.deepEqual(who(), ['person and person'], "a call that stays a person's");

  const [tool, ...args] = hostWords(REPO, 9).comment;
  execFileSync(tool, [...args, 'silent for 40 min'], { env: { ...env, RT_GITHUB_APP_FILE: undefined, GH_TOKEN: undefined, GITHUB_TOKEN: undefined }, stdio: 'ignore' });
  assert.deepEqual(who(), ['app'], "the watchdog's command, in a timer's environment, which names no App");
});

// protects: every comment that is kept in place, since its tool first asks who it is (process)
test("[2960-dfc37b] who the factory is, asked as the App, is the App's own account", async (t) => {
  const { env, answers, calls } = await stand(t);
  living(t, env);
  answers({ out: JSON.stringify({ id: 41, login: BOT }) });
  assert.deepEqual(portsOf(productRepo()).tracker.account(), { ok: true, value: { id: '41', login: BOT, email: `41+${BOT}@users.noreply.github.com` } });
  ghRun(['api', '--jq', '.login', 'user'], { env });
  assert.deepEqual(calls().map((c) => c.args), [['api', `users/${BOT}`], ['api', '--jq', '.login', `users/${BOT}`]]);
});

// protects: a message that names no sender, and a public release that no owner makes, once the factory has an account of its own (process)
test("[2960-dfc37b] where a person is meant, who it is is asked with the person's login", async (t) => {
  const { env, answers, calls, whoOf } = await stand(t);
  living(t, env);
  const ada = { out: JSON.stringify({ id: 7, login: 'ada' }) };
  answers(ada, ada);
  assert.deepEqual([githubLogin(process.env), publisherOn(OTHER).login], ['ada', 'ada']);
  assert.deepEqual(calls().map((c) => [c.args, whoOf(c.held.GH_TOKEN)]), [[['api', 'user'], 'person'], [['api', 'user'], 'person']]);
});

// protects: a deployment with a person's board, which no App can reach, stopped by its first read of it (process)
test("[2960-dfc37b] a person's board is read and written as the person, and an organisation's as the App", async (t) => {
  const { github, env, answers, who } = await stand(t, { owner: 'User' });
  const limitDir = path.join(github.dir, 'state');
  const call = (/** @type {string[]} */ args) => ghRun(args, { env: { ...env, RT_BOARD_NUMBER: '4' }, limitDir, probe: false, waits: [] });
  const BOARD = ['project', 'item-list', '4', '--owner', REPO.split('/')[0]];
  call(BOARD);
  call(['issue', 'view', '5']);
  assert.deepEqual(who(), ['person and person', 'app']);
  answers({ err: LIMITED });
  assert.throws(() => call(BOARD), /rate limit/);
  assert.deepEqual(limitRecords(limitDir).map((r) => r.account), [undefined], "its limit is the person's too");
  who();
  github.set({ owner: 'Organization' });
  fs.rmSync(github.cache, { recursive: true });
  call(BOARD);
  assert.deepEqual(who(), ['app']);
});

// protects: a comment that speaks of a board sent as the person (unit)
test("[2960-dfc37b] a call is a board's by its command, its route or its query's fields, and never by a text", () => {
  const query = (/** @type {string} */ text) => ['api', 'graphql', '-f', `query=${text}`];
  const boards = [['project', 'view', '4'], ['api', 'users/a/projectsV2/4/items?per_page=100'], query('{ repository(owner: "a", name: "b") { issue(number: 5) { projectItems(first: 1) { nodes { id } } } } }'), query('mutation { addProjectV2ItemById(input: { projectId: "P", contentId: "I" }) { item { id } } }')];
  const others = [['issue', 'comment', '5', '--body', 'gh project'], query('mutation { addComment(input: {subjectId: "I", body: "\\"projectItems\\" and projectV2"}) { clientMutationId } }'), query('{ viewer { login } }')];
  assert.deepEqual([boards.map(isBoardCall), others.map(isBoardCall)], [boards.map(() => true), others.map(() => false)]);
});

// protects: a call read as another repository's by a text it carries, which would send it as the person (unit)
test("[2960-dfc37b] a call's repository is read where gh takes it, and never from a person's text", () => {
  const query = (/** @type {string} */ text, /** @type {string[]} */ ...fields) => ['api', 'graphql', '-f', `query=${text}`, ...fields];
  const VARIABLES = 'query($o: String!, $r: String!) { repository(owner: $o, name: $r) { id } }';
  /** @type {[string | null, string[], Record<string, string>?][]} */
  const cases = [
    ['a/b', ['issue', 'view', '5', '--repo', 'A/b']], ['a/b', ['issue', 'view', '5', '-Ra/b']], ['a/b', ['pr', 'list', '--repo=https://github.com/a/b.git']],
    ['a/b', ['issue', 'view', 'https://github.com/a/b/issues/5', '-R', 'c/d']], ['a/b', ['issue', 'view', '--json', 'title', 'https://github.com/a/b/issues/5'], { GH_REPO: 'c/d' }], ['a/b', ['issue', 'view', '--comments', 'https://github.com/a/b/issues/5']],
    ['a/b', ['repo', 'view', '--json', 'name', 'a/b']], ['a/b', ['issue', 'view', '5', '-cR', 'a/b']], ['a/b', ['pr', 'create', '-d', '-R', 'a/b']], ['c/d', ['issue', 'close', '5', '-c', 'https://github.com/a/b/issues/5'], { GH_REPO: 'c/d' }], [null, ['issue', 'close', '5', '-cRa/b']],
    [null, ['issue', 'comment', '5', '--body', 'https://github.com/a/b/issues/5']], [null, ['project', 'item-add', '4', '--url', 'https://github.com/a/b/issues/5']], ['a/b', ['repo', 'view', 'a/b', '--json', 'name']],
    ['forge.example/a/b', ['issue', 'view', '5', '-R', 'forge.example/a/b']], ['a/b', ['issue', 'view', '5', '-R', 'github.com/a/b']],
    ['a/b', ['api', 'repos/a/b/issues/5/comments?per_page=100']], ['a/b', ['api', '-X', 'PATCH', '/repos/a/b', '-f', 'body=repos/c/d']], ['a/b', ['api', 'https://api.github.com/repos/a/b']],
    ['forge.example/a/b', ['api', '--hostname', 'forge.example', 'repos/a/b']], ['forge.example/', ['api', 'user', '--hostname=forge.example']],
    ['a/b', ['api', 'search/issues?q=repo%3Aa%2Fb+is%3Aissue&per_page=1']],
    ['a/b', query('{ repository(owner: "a", name: "b") { id } }')], ['a/b', query(VARIABLES, '-f', 'o=a', '-F', 'r=b')],
    ['a/b', query('{ search(query: "repo:a/b is:issue in:title \\"repo:c/d\\"", type: ISSUE, first: 1) { issueCount } }')],
    [null, query('mutation { addComment(input: {subjectId: "I_1", body: """repository(owner: "c", name: "d")"""}) { clientMutationId } }')],
    [null, query('{ node(id: "I_1") { id } }'), { GH_REPO: 'c/d' }], [null, query('{ x: repository(owner: "a", name: "b") { id } y: repository(owner: "c", name: "d") { id } }')],
    [null, ['api', 'rate_limit']], [null, ['issue', 'comment', '5', '--body', '-Rc/d']], [null, ['issue', 'comment', '5', '--body', '--repo c/d']],
    ['a/b', ['issue', 'view', '5'], { GH_REPO: 'a/b' }], ['a/b', ['api', 'repos/{owner}/{repo}/issues'], { GH_REPO: 'github.com/a/b' }], ['a/b', query(VARIABLES, '-F', 'o={owner}', '-F', 'r={repo}'), { GH_REPO: 'a/b' }],
    ['forge.example/', ['issue', 'view', '5'], { GH_HOST: 'forge.example' }],
  ];
  for (const [repo, args, env] of cases) assert.equal(repoOfCall(args, env), repo, args.join(' '));
});

// protects: a write made with the person's login because the App's token could not be had (process)
test("[2960-8c8201] a token that cannot be made fails the call with its reason, and nothing is sent with the person's login", async (t) => {
  const { github, env, calls, who } = await stand(t, { repos: [] });
  const comment = ['issue', 'comment', '5', '--repo', REPO, '--body', 'x'];
  const refused = (/** @type {Parameters<typeof ghRun>[1]} */ o = {}, args = comment) => {
    try {
      ghRun(args, { env, waits: [], ...o });
    } catch (error) {
      return /** @type {any} */ (error);
    }
    return assert.fail('it was sent');
  };
  assert.match(refused().message, /^the GitHub App example-trains is not installed on example-owner\/example-repo: add the repository at /);
  const said = spawnSync(process.execPath, [HOST, ...comment], { env, encoding: 'utf8' });
  assert.deepEqual([said.status, said.stderr.split('\n').length], [1, 2]);
  assert.match(said.stderr, /^host: the GitHub App example-trains is not installed /);
  assert.match(refused({ env: { ...env, RT_GITHUB_APP_FILE: path.join(github.dir, 'gone.json') } }).message, /gone\.json \(RT_GITHUB_APP_FILE\) cannot be read/);
  assert.match(refused({ env: { ...env, RT_GITHUB_APP_FILE: 'beside-me.json' } }).message, /RT_GITHUB_APP_FILE.* Correct it there/, 'a value the settings refuse is no App that is not set');

  const settings = path.join(github.env.HOME, '.config/rt-train/dispatch.env');
  fs.mkdirSync(path.dirname(settings), { recursive: true });
  fs.writeFileSync(settings, `RT_NO_SUCH_NAME=1\nRT_GITHUB_APP_FILE=${github.file}\n`);
  const { RT_GITHUB_APP_FILE: _, ...bare } = env;
  const rest = ['api', `repos/${REPO}`];
  assert.match(refused({ env: bare }, rest).message, /RT_NO_SUCH_NAME, which no tool reads/, 'settings that do not read, and name an App');
  assert.deepEqual(calls(), [], 'nothing was sent');
  for (const text of ['RT_NO_SUCH_NAME=1\n', 'RT_NO_SUCH_NAME=1\nRT_GITHUB_APP_FILE=none # no App\n']) {
    fs.writeFileSync(settings, text);
    ghRun(rest, { env: bare });
    assert.deepEqual(who(), ['person and person'], `settings that do not read, and name none: ${text}`);
  }
  fs.rmSync(settings);

  github.set({ token: /** @type {any} */ ({ status: 429, headers: { 'retry-after': '7' } }) });
  /** @type {number[]} */
  const waited = [];
  ghRun(comment, { env, onLimit: () => null, sleep: (ms) => (waited.push(ms), github.set({})) });
  assert.deepEqual([waited, who()], [[7000], ['app']], "GitHub's limit on the token is waited out as the call's own");

  const late = refused({ env: { ...env, XDG_CACHE_HOME: path.join(github.dir, 'no-tokens'), STAND_IN_GITHUB_APP: LATE } });
  assert.deepEqual([late.message, late.indeterminate, late.code], ['GitHub did not answer the App in 15 s', undefined, undefined], 'a write that was never sent is not one that may have landed');
  assert.deepEqual(calls(), []);
});

// protects: a comment posted twice, or a train stopped, by one token that GitHub no longer takes (process)
test('[2960-aaab3a] a 401 renews the token once, and a write that may have been made is not made again', async (t) => {
  const { github, env, answers, calls, whoOf } = await stand(t);
  /** The tokens each call since carried, all the App's. */
  const tokens = () => calls().map((c) => (assert.equal(whoOf(c.held.GH_TOKEN), 'app'), c.held.GH_TOKEN));
  for (const args of [['issue', 'view', '5', '--json', 'title'], ['api', '-X', 'PATCH', `repos/${REPO}/issues/comments/1`, '-f', 'body=x'], ['issue', 'comment', '5', '--body', 'x']]) {
    answers({ err: REFUSED }, { out: 'made' });
    assert.equal(ghRun(args, { env }), 'made', args.join(' '));
    const [first, second, ...more] = tokens();
    assert.ok(first !== second && second && !more.length, args.join(' '));
  }
  const failed = (/** @type {string[]} */ args) => {
    try {
      ghRun(args, { env });
    } catch (error) {
      return /** @type {any} */ (error);
    }
    return assert.fail('it was answered');
  };
  answers({ err: REFUSED }, { err: REFUSED }, { out: 'a third' });
  assert.match(failed(['issue', 'view', '5']).stderr, /did not take the token of example-trains\[bot\], the factory's App, and the new one after it: .*; no gh auth login mends it\n$/);
  assert.equal(new Set(tokens()).size, 2, 'the second is the error');

  answers({ err: REFUSED });
  const edit = failed(['issue', 'edit', '5', '--add-label', 'a', '--title', 'b']);
  assert.ok(edit.indeterminate, 'gh may have made one of its writes');
  ghRun(['issue', 'view', '5'], { env });
  assert.equal(new Set(tokens()).size, 2, 'sent once, and the next call has a new token');

  answers({ err: REFUSED });
  const piped = spawnSync(process.execPath, [HOST, 'issue', 'comment', '5', '--body-file', '-'], { env, input: 'the body', encoding: 'utf8' });
  assert.equal(piped.status, 1);
  assert.match(piped.stderr, /so the next call asks for a new one/);
  assert.equal(tokens().length, 1, "gh has read the caller's stdin, which a second run would find empty");
  assert.equal(github.asks().length, 7);

  github.set({ lifeMs: 290_000 });
  fs.rmSync(github.cache, { recursive: true });
  for (const n of ['5', '6']) ghRun(['issue', 'view', n], { env });
  assert.equal(new Set(tokens()).size, 2, 'one near its end is renewed before the call');
});

// protects: the App's calls said to be held, or said to be free, by what the person's login spent (process)
test("[2960-f77ae1] a limit is kept by its account: neither holds, clears or hides the other's", async (t) => {
  const { github, env, answers, who } = await stand(t);
  const limitDir = path.join(github.dir, 'state');
  const reset = Math.floor(Date.now() / 1000) + 3600;
  const call = (/** @type {string} */ repo) => ghRun(['api', `repos/${repo}`], { env, limitDir, probe: true, waits: [], sleep: () => assert.fail('a call waited') });
  const met = () => {
    answers({ err: LIMITED }, { out: JSON.stringify({ resources: { core: { limit: 5000, remaining: 0, reset } } }) });
    return { throws: RegExp('rate limit exceeded') };
  };
  const kept = () => limitRecords(limitDir).map((r) => r.account ?? 'the login');

  assert.throws(() => call(OTHER), met().throws);
  assert.deepEqual([who(), kept()], [['person and person', 'person and person'], ['the login']]);
  call(REPO);
  assert.deepEqual([who(), kept()], [['app'], ['the login']], "the App's call goes at once, and its answer frees nobody else");
  assert.throws(() => call(REPO), met().throws);
  assert.deepEqual([who(), kept().sort()], [['app', 'app'], [BOT, 'the login']], "the limit's own reading is the account's too");
  const said = standingLimits(limitRecords(limitDir), Date.now());
  assert.equal(new Set(said.map((l) => l.id)).size, 2);
  assert.deepEqual(said.map((l) => l.what.split(':')[0]).sort(), ['github.com limits core', `github.com limits core for ${BOT}`]);
  answers();
  call(OTHER);
  assert.deepEqual(kept(), [BOT]);
  call(REPO);
  assert.deepEqual(kept(), []);
});

// protects: a person's token left in a shell that speaks for the factory, and a car that speaks for the App (process)
test("[2960-f5002f] through train/host.mjs a person's token never reaches the product's repository, and a car's own identity does", async (t) => {
  const { github, env, who, calls } = await stand(t);
  const checkout = path.join(github.dir, 'checkout');
  copySystem(path.join(checkout, 'rational-trains'));
  const token = path.join(github.dir, 'car-token');
  fs.writeFileSync(token, CARS, { mode: 0o600 });
  spawnSync('git', ['init', '-q', checkout]);
  const settings = { ...NAMES_ENV, RT_GITHUB_APP_FILE: github.file, RT_CAR_TOKEN_FILE: token };
  fs.writeFileSync(path.join(checkout, ENV_FILE), Object.entries(settings).map(([k, v]) => `${k}="${v}"\n`).join(''));
  const { RT_GITHUB_APP_FILE: _, XDG_CACHE_HOME: __, ...bare } = env;
  const run = (/** @type {string[]} */ ...command) => {
    const r = spawnSync(process.execPath, [...command, 'rational-trains/train/host.mjs', 'issue', 'view', '5'], { cwd: checkout, env: bare, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  };
  run();
  const [{ names, held }] = calls();
  assert.deepEqual([names.includes('GITHUB_TOKEN'), github.asks().map((r) => r.gave)], [false, [held.GH_TOKEN]]);
  // The App's token is in the cache by now, so a car taken for the App would have it.
  run('rational-trains/train/car-identity.mjs', 'run', '--', 'node');
  assert.deepEqual(who(), ['car']);
});

// protects: Dependabot's alerts read with the person's login, or an unread list counted as no alert (process)
test("[2960-161f54] the alerts are read with the App's token for them alone, and without the permission they are not read", async (t) => {
  const { github, env, answers, calls } = await stand(t);
  const ctx = { exec: () => assert.fail('gh was asked for a token') };
  /** @type {string[]} */
  const sent = [];
  let refuse = 0;
  const fetch = /** @type {any} */ (async (/** @type {string} */ _url, /** @type {{ headers: { authorization: string } }} */ init) => {
    sent.push(init.headers.authorization.slice('Bearer '.length));
    return (refuse -= 1) >= 0 ? new Response('{}', { status: 401 }) : new Response('[]');
  });
  const read = (more = {}) => openAlerts(ctx, { env: { ...env, ...more }, repo: REPO, fetch });
  assert.deepEqual(await read(), { alerts: [] });
  assert.deepEqual(github.given(sent[0]), { vulnerability_alerts: 'read' });
  refuse = 1;
  assert.deepEqual(await read(), { alerts: [] });
  assert.deepEqual([sent.length, sent[1] === sent[0], github.given(sent[2])], [3, true, { vulnerability_alerts: 'read' }], 'one 401 renews it');
  await read({ RT_GITHUB_ALERTS_TOKEN: 'named-for-them' });
  assert.equal(sent[3], 'named-for-them');

  living(t, env);
  answers({ out: 'private' });
  const found = await portsOf(productRepo(), { fetch }).tracker.advisories?.();
  assert.deepEqual([found, calls().map((c) => c.args[0])], [{ ok: true, value: [] }, ['api']]);

  github.set({ permissions: { ...ALL, vulnerability_alerts: undefined } });
  fs.rmSync(github.cache, { recursive: true });
  assert.match(String((await read()).skipped), /^not read: the GitHub App example-trains was not given vulnerability_alerts: read on example-owner\/example-repo: add it/);
  ghRun(['issue', 'view', '5'], { env });
  assert.equal(sent.length, 5, 'nothing was asked with another token, and every other call goes on');
});

// protects: a write by a node's id made as the person, since it names no repository (process)
test("[2960-8e5fcb] a GraphQL call that names no repository carries the App's token, and the runners are asked with their own right", async (t) => {
  const { github, env, calls, who, whoOf } = await stand(t);
  for (const text of ['mutation { addComment(input: {subjectId: "I_1", body: "x"}) { clientMutationId } }', '{ node(id: "I_1") { id } }']) ghRun(['api', 'graphql', '-f', `query=${text}`], { env });
  ghRun(['api', 'rate_limit'], { env });
  assert.deepEqual(who(), ['app', 'app', 'app']);
  const { metadata, issues, administration } = github.asks()[0].body.permissions;
  assert.deepEqual([metadata, issues, administration], ['read', 'write', undefined]);
  ghRun(['api', `repos/${REPO}/actions/runners?per_page=100`], { env });
  assert.equal(whoOf(calls()[0].held.GH_TOKEN), 'app');
  assert.deepEqual(github.asks()[1].body.permissions, { administration: 'read' });
});

// protects: a deployment with no App whose calls change under it (process)
test('[2960-0090c9] with no App set each call and the environment of its child are the ones they were', async (t) => {
  const { github, without, calls, whoOf } = await stand(t);
  living(t, without);
  const names = Object.keys(without).sort();
  for (const [name, call] of Object.entries(RUNNERS)) {
    await call(REPO);
    const [made, ...more] = calls();
    assert.deepEqual(more, [], name);
    assert.deepEqual([made.names, whoOf(made.held.GH_TOKEN), whoOf(made.held.GITHUB_TOKEN)], [name === 'train/host.mjs' ? [...names, 'GH_HOST', 'GH_REPO'].sort() : names, 'person', 'person'], name);
  }
  assert.deepEqual(hostWords(REPO, 9).comment, ['gh', 'issue', 'comment', '9', '--repo', REPO, '--body']);
  /** @type {any[]} */
  const given = [];
  const run = /** @type {any} */ ((/** @type {string} */ _, /** @type {string[]} */ __, /** @type {object} */ o) => (given.push(o), '{}'));
  ghRun(['issue', 'view', '5'], { run });
  ghRun(['issue', 'view', '5'], { run, env: without });
  assert.deepEqual(['env' in given[0], given[1].env === without], [false, true]);
  assert.deepEqual(github.asked(), []);
});
