// @ts-check
import { FAKE, REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { text } from 'node:stream/consumers';

import { scrub, holdsSecret } from '../../cloud-reviewer/lib/scrub.mjs';
import { treeFiles } from '../../lib/boundary.mjs';
import { ownAccount, readApp } from '../../lib/code-host/github/app/account.mjs';
import { asApp, installationOf, jwtOf, mint } from '../../lib/code-host/github/app/mint.mjs';
import { ordinaryRights, RIGHTS, rowsFor } from '../../lib/code-host/github/app/rights.mjs';
import { addItemById, boardPage, writeValues } from '../../lib/code-host/github/board.mjs';
import { limitOf } from '../../lib/code-host/github/gh/limit.mjs';
import { limited } from '../../lib/code-host/github/gh/run.mjs';
import { factoryAccount, productHost } from '../../lib/code-host/hosts.mjs';
import { loadSettings, REGISTRY } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { ALL, githubApp, LATE } from './fixtures/github-app.mjs';

/** @typedef {import('../../lib/code-host/hosts.mjs').Own} Own */
/** @typedef {import('../../lib/code-host/hosts.mjs').Rights} Rights */
/** @typedef {Awaited<ReturnType<typeof githubApp>>} Stand */

const CODE = Object.freeze({ repo: REPO, rights: /** @type {Rights} */ ({ code: 'write' }) });
const ACCOUNT = path.join(systemRoot(), 'lib/code-host/github/app/account.mjs');

/** @param {Stand} github @param {Record<string, string>} [more] @returns {Own} */
const own = (github, more = {}) => ownAccount({ env: { ...github.env, ...more } }) ?? assert.fail('an App is set');

/** What a call threw, its words and its `stderr` held to no secret of this App. @param {() => unknown} call @param {Stand} github @returns {Promise<any>} */
async function refused(call, github) {
  /** @type {any} */
  let error;
  await assert.rejects(async () => call(), (e) => ((error = e), true));
  const said = `${error.message}\n${error.stderr ?? ''}`;
  for (const line of github.app.pem.split('\n').filter((l) => l.length > 20)) assert.ok(!said.includes(line), 'no line of the key');
  assert.equal(scrub(said), said, 'nothing with a secret\'s shape');
  return error;
}

// protects: a JWT GitHub refuses from a machine whose clock is a little off (unit)
test('[2959-6b7a91] the JWT verifies with the public half, and its times hold with the clock 50 seconds off either way', async (t) => {
  const github = await githubApp(t);
  const now = Date.parse('2027-01-01T12:00:00Z');
  const jwt = jwtOf(readApp(github.file), now);
  const [head, body, signature] = jwt.split('.');
  const verified = (/** @type {crypto.KeyLike} */ key) => crypto.verify('RSA-SHA256', Buffer.from(`${head}.${body}`), key, Buffer.from(signature, 'base64url'));
  assert.ok(verified(github.publicKey));
  assert.ok(!verified(crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey), "another key's public half");
  const [header, claims] = [head, body].map((part) => JSON.parse(Buffer.from(part, 'base64url').toString()));
  assert.deepEqual([header.alg, claims.iss], ['RS256', github.app.client_id]);
  for (const off of [-50, 0, 50]) {
    const theirs = now / 1000 + off;
    assert.ok(claims.iat <= theirs, `issued in GitHub's future, ${off} s`);
    assert.ok(claims.exp > theirs && claims.exp - theirs <= 600, `more than ten minutes ahead, ${off} s`);
  }
  assert.equal(scrub(`Bearer ${jwt}`), 'Bearer [redacted]');
});

// protects: a token that can do more than was asked, or reach another repository of the installation (process)
test('[2959-bb9266] the request names one repository and the rights asked, and what the App was not given is refused by name', async (t) => {
  const github = await githubApp(t, { permissions: { ...ALL, checks: undefined, contents: 'read' } });
  const got = own(github).token({ repo: REPO, rights: { issues: 'write', code: 'read' } });
  assert.deepEqual(github.asks().map((r) => r.body), [{ repositories: [FAKE.repoName], permissions: { issues: 'write', contents: 'read' } }]);
  assert.ok(got.narrowed && Number(got.expiresAt) > Date.now());
  const lacking = await refused(() => own(github).token({ repo: REPO, rights: { issues: 'write', code: 'write', checks: 'read' } }), github);
  assert.match(lacking.message, /example-trains was not given contents: write, checks: read on example-owner\/example-repo: add it on the App's page, then accept it/);
  assert.ok(lacking.noToken);
  const why = async (/** @type {any} */ ask) => (await refused(() => mint(readApp(github.file), { repo: REPO, ...ask }), github)).message;
  assert.match(await why({ rights: {} }), /with no right named/);
  assert.match(await why({ rights: { everything: 'write' } }), /no right is called everything/);
  assert.match(await why({ repo: 'example-owner/../x', rights: { code: 'read' } }), /one repository, owner\/name/);
  assert.match(await why({ repo: 'example-owner/other', rights: { code: 'read' } }), /is not installed on example-owner\/other: add the repository at https:\/\/github\.com\/apps\/example-trains\/installations\/new$/);
  github.set({ suspended: '2027-01-01T00:00:00Z' });
  assert.match(await why({ rights: { runs: 'read' } }), /is suspended on example-owner\/example-repo/);
  assert.equal(github.asks().length, 1, 'a refusal asks for no token');
});

/** Node processes that each ask for one token once all of them are ready. @param {Stand} github @param {number} n @returns {Promise<string[]>} */
async function atOnce(github, n) {
  const script = `const own = (await import(${JSON.stringify(ACCOUNT)})).ownAccount(); process.stdout.write('ready '); for await (const _ of process.stdin); process.stdout.write(own.token(${JSON.stringify(CODE)}).token);`;
  const children = Array.from({ length: n }, () => spawn(process.execPath, ['--input-type=module', '-e', script], { env: github.env, stdio: ['pipe', 'pipe', 'inherit'] }));
  const said = children.map((c) => text(c.stdout));
  await Promise.all(children.map((c) => once(c.stdout, 'readable', { signal: AbortSignal.timeout(60_000) })));
  for (const c of children) c.stdin.end();
  return (await Promise.all(said)).map((s) => s.replace(/^ready /, ''));
}

// protects: a tick, a conductor and the lanes each asking GitHub for a token of their own, or going on with a dead one (process)
test('[2959-aa6c6d] four processes that ask at once make one request; a token near its end or refused is not served', async (t) => {
  const github = await githubApp(t, { holdMs: 1500 });
  const four = await atOnce(github, 4);
  assert.equal(new Set(four).size, 1);
  assert.equal(github.asks().length, 1);
  const [name] = fs.readdirSync(github.cache).filter((f) => f.endsWith('.json'));
  assert.deepEqual([github.cache, path.join(github.cache, name)].map((f) => fs.statSync(f).mode & 0o777), [0o700, 0o600]);

  github.set({ lifeMs: 290_000 });
  const app = own(github);
  assert.equal(app.token({ ...CODE, repo: REPO.toUpperCase() }).token, four[0], 'the same token while it is good');
  assert.notEqual(app.token({ repo: REPO, rights: { issues: 'write' } }).token, four[0], 'other rights, another token');
  assert.equal(github.asks().length, 2);

  app.refused(CODE, four[0]);
  const short = app.token(CODE).token;
  const [next] = await atOnce(github, 1);
  assert.equal(new Set([four[0], short, next]).size, 3, 'neither the one GitHub refused nor one with under five minutes left, in any process');

  github.set({ lifeMs: 310_000 });
  const good = app.token(CODE).token;
  app.refused(CODE, four[0]);
  assert.equal(app.token(CODE).token, good, 'a late word on an older token leaves the newer');

  const at = path.join(github.cache, name);
  for (const spoil of [() => fs.chmodSync(at, 0o644), () => fs.writeFileSync(at, '{"token":'), () => fs.writeFileSync(at, JSON.stringify({ expires_at: '2999-01-01T00:00:00Z' }))]) {
    const before = app.token(CODE).token;
    spoil();
    assert.notEqual(app.token(CODE).token, before, 'a spoilt file is no token');
  }
});

// protects: a key file's bytes, or an answer's, in a line a person pastes into an issue (process)
test('[2959-c03b54] a bad key file and an answer with no token each refuse in a line with no secret', async (t) => {
  const github = await githubApp(t);
  const put = (/** @type {unknown} */ held, mode = 0o600, at = path.join(github.dir, 'bad.json')) => {
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.writeFileSync(at, typeof held === 'string' ? held : JSON.stringify(held));
    fs.chmodSync(at, mode);
    return at;
  };
  const why = async (/** @type {string} */ file) => {
    const { message } = await refused(() => own(github, { RT_GITHUB_APP_FILE: file }), github);
    assert.ok(message.startsWith(`the GitHub App's file ${file} (RT_GITHUB_APP_FILE) `), message);
    return message;
  };
  assert.match(await why(put(github.app, 0o640)), /readable by others \(mode 640\): it is used only at mode 600/);
  assert.match(await why(put(github.app.pem)), /does not hold JSON with the App's client_id, slug and pem/);
  assert.match(await why(put({ ...github.app, slug: undefined })), /does not hold JSON/);
  assert.match(await why(put({ ...github.app, pem: github.app.pem.slice(0, 300) })), /holds no RSA private key/);
  const ec = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256', privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  assert.match(await why(put({ ...github.app, pem: ec.privateKey })), /holds no RSA private key/);
  assert.match(await why(path.join(github.dir, 'none.json')), /cannot be read \(ENOENT\)/);
  assert.match(await why(github.dir), /is not a file/);
  const inside = put(github.app, 0o600, path.join(github.dir, 'work', 'a', 'app.json'));
  const git = path.join(github.dir, 'work', '.git');
  fs.mkdirSync(git);
  assert.ok(own(github, { RT_GITHUB_APP_FILE: inside }), 'an empty .git is no checkout');
  fs.writeFileSync(path.join(git, 'HEAD'), 'ref: refs/heads/main\n');
  assert.match(await why(inside), /is inside a git checkout/);
  fs.rmSync(git, { recursive: true });
  fs.writeFileSync(git, 'gitdir: /elsewhere\n');
  assert.match(await why(inside), /is inside a git checkout/, "a worktree's");

  const secret = `${['gh', 's_'].join('')}${'a1B2'.repeat(12)}`;
  const answers = [{ status: 201, body: { tokn: secret } }, { status: 201, body: { token: `${secret}\nx`, expires_at: '2999-01-01T00:00:00Z' } }, { status: 201, body: { token: secret } }, { status: 201, body: `not JSON ${secret}` }, { status: 422, body: { message: secret } }];
  for (const token of answers) {
    github.set({ token });
    assert.match((await refused(() => mint(readApp(github.file), CODE), github)).message, new RegExp(`^GitHub gave the App example-trains no token for example-owner/example-repo \\(HTTP ${token.status}\\)$`));
  }
});

// protects: a token of GitHub's longer form refused by its shape, or left whole in a log or an upload (process)
test('[2959-c03b54] a token of 300 characters with dots is taken and scrubbed, and so is a short one', async (t) => {
  const { token } = own(await githubApp(t)).token(CODE);
  assert.equal(token.length, 300);
  assert.match(token, /\./);
  for (const one of [token, `${['gh', 's_'].join('')}${'a1B2'.repeat(9)}`]) {
    assert.equal(scrub(`remote: ${one}. Then`), 'remote: [redacted]. Then');
    assert.ok(holdsSecret(`x ${one} y`), 'the upload scan refuses it');
  }
});

// protects: the board's permission asked of an App that cannot hold it, or left out where the board needs it (process)
test("[2959-b62014] an organisation's board is asked for and works, and a person's or none is left out", async (t) => {
  const named = (/** @type {Parameters<typeof rowsFor>[0]} */ of) => rowsFor(of).map((r) => r.permission);
  assert.ok(named({ board: true, ownedBy: 'organization' }).includes('organization_projects'));
  for (const of of /** @type {const} */ ([{ board: false, ownedBy: 'organization' }, { board: true, ownedBy: 'person' }, { board: false, ownedBy: 'person' }])) assert.ok(!named(of).includes('organization_projects'), JSON.stringify(of));
  assert.deepEqual(rowsFor({ board: true, ownedBy: 'organization' }), [...RIGHTS]);
  assert.deepEqual(Object.fromEntries(RIGHTS.map((r) => [r.permission, r.level])), ALL, 'every permission the system needs, at the level it needs');

  const github = await githubApp(t);
  const rights = (/** @type {string} */ number) => ordinaryRights(loadSettings({ env: { ...github.env, RT_BOARD_NUMBER: number } }));
  assert.deepEqual([rights('4').boards, rights('none').boards, rights('4').runners, rights('4').alerts], ['write', undefined, undefined, undefined], 'an optional right is asked alone');
  const ask = (/** @type {string} */ number) => github.given(own(github).token({ repo: REPO, rights: rights(number) }).token);
  assert.equal(ask('4').organization_projects, 'write');
  assert.equal(ask('none').organization_projects, undefined);

  const gh = (/** @type {string} */ token) => (/** @type {string[]} */ args) => {
    const query = String(args.find((a) => a.startsWith('query=')));
    const may = github.given(token)?.organization_projects;
    if (may !== 'write' && !(may === 'read' && query.startsWith('query=query'))) throw Object.assign(new Error('Command failed'), { stderr: 'gh: Resource not accessible by integration' });
    return JSON.stringify({ data: { node: { items: { pageInfo: {}, nodes: [{ id: 'PVTI_1' }] } }, addProjectV2ItemById: { item: { id: 'PVTI_2' } } } });
  };
  const uses = (/** @type {string} */ token) => [
    () => boardPage(gh(token), 'PVT_1', null).nodes.length,
    () => addItemById('PVT_1', { id: 'I_1', number: 1 }, { gh: gh(token) }),
    () => writeValues({ projectId: 'PVT_1', itemId: 'PVTI_2', writes: [{ fieldId: 'F', type: 'text', value: 'x' }] }, { gh: gh(token) }),
  ];
  assert.deepEqual(uses(own(github).token({ repo: REPO, rights: { boards: 'write' } }).token).map((use) => use()), [1, 'PVTI_2', true]);
  for (const use of uses(own(github).token({ repo: REPO, rights: { issues: 'write' } }).token)) assert.throws(use, (/** @type {any} */ e) => /not accessible/.test(e.stderr));

  const person = await githubApp(t, { owner: 'User', permissions: { ...ALL, organization_projects: undefined } });
  const theirs = person.given(own(person).token({ repo: REPO, rights: rights('4') }).token);
  assert.deepEqual([theirs.organization_projects, theirs.contents], [undefined, 'write']);
  assert.match((await refused(() => mint(readApp(person.file), { repo: REPO, rights: { boards: 'write' } }), person)).message, /a person's board is out of an App's reach/);
});

// protects: a check of the App that cannot tell what it is, where it is installed, or what it was given there (process)
test('the App reads itself and its installation, whose permissions are those the table is compared with', async (t) => {
  const github = await githubApp(t);
  const app = readApp(github.file);
  const { status, answer } = await asApp(app, '/app');
  assert.deepEqual([status, answer.slug], [200, 'example-trains']);
  const at = await installationOf(app, REPO);
  assert.deepEqual([at.permissions, at.account.type, at.suspended_at], [ALL, 'Organization', null]);
  github.set({ installation: { status: 301, headers: { location: 'https://api.github.com/repositories/1/installation' } } });
  assert.match((await refused(() => installationOf(app, REPO), github)).message, /^GitHub did not say where the App example-trains is installed for example-owner\/example-repo \(HTTP 301\)$/);
});

// protects: a limit or a lost answer of the token's own request read as a bad key, and given up on (process)
test("a rate limit, a failure and a clock that is off are each said, in a gh error's own shape", async (t) => {
  const github = await githubApp(t);
  const said = (/** @type {Parameters<Stand['set']>[0]} */ world) => {
    github.set(world);
    return refused(() => mint(readApp(github.file), CODE), github);
  };
  const reset = String(Math.floor(Date.now() / 1000) + 1000);
  for (const answer of [{ status: 403, headers: { 'retry-after': '60' } }, { status: 429, headers: {} }, { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': reset } }, { status: 403, body: { message: 'You have exceeded a secondary rate limit' } }]) {
    const error = await said({ installation: answer });
    assert.ok(limited(error) && error.noToken, error.message);
    const wait = limitOf(['api', 'user'], error, null).retryMs;
    if (answer.headers?.['retry-after']) assert.equal(wait, 60_000);
    else if (answer.headers?.['x-ratelimit-reset']) assert.ok(Number(wait) > 900_000 && Number(wait) <= 1_000_000, String(wait));
    else assert.equal(wait, null);
  }
  const failed = await said({ token: { status: 502, body: 'bad gateway' } });
  assert.deepEqual([failed.stderr, limited(failed)], ['GitHub failed (HTTP 502)', false]);
  assert.ok(!limited(await said({ installation: { status: 403, body: { message: 'Forbidden' } } })));
  assert.match((await said({ clockMs: 20 * 60_000 })).message, /this machine's clock is 1[12]\d\d s behind GitHub's: set it/);
  assert.match((await said({ clockMs: -20 * 60_000 })).message, /this machine's clock is 1[12]\d\d s ahead of GitHub's: set it/);
  fs.writeFileSync(github.file, JSON.stringify({ ...github.app, client_id: 'Iv23another' }));
  assert.match((await said({})).message, /\(HTTP 401\): the client_id and the pem are not of one App, or the key was deleted/);
  const late = await refused(() => own(github, { STAND_IN_GITHUB_APP: LATE }).token(CODE), github);
  assert.deepEqual([late.code, late.noToken], ['ETIMEDOUT', true], 'a lost answer, through the process that asks');
  const gone = net.createServer().listen(0, '127.0.0.1');
  await once(gone, 'listening');
  const { port } = /** @type {net.AddressInfo} */ (gone.address());
  gone.close();
  await once(gone, 'close');
  const lost = await refused(() => own(github, { STAND_IN_GITHUB_APP: `http://127.0.0.1:${port}` }).token(CODE), github);
  assert.deepEqual([lost.stderr, lost.code], ['GitHub could not be reached (ECONNREFUSED)', undefined]);
});

// protects: a second host's bot taken for none, or a tool that must know there is an App (unit)
test("[2959-70a832] a host with a bot's account answers the same part, and one with no such part leaves the person's login", () => {
  const github = productHost();
  /** @type {string[]} */
  const told = [];
  /** @type {import('../../lib/code-host/hosts.mjs').Adapter} */
  const bots = { ...github, host: 'code.example', own: () => ({ login: 'trains-bot', token: () => ({ token: 'never-ends', expiresAt: null, narrowed: false }), refused: (_, token) => void told.push(token) }) };
  const bot = factoryAccount(bots) ?? assert.fail('a bot is an account');
  assert.deepEqual([bot.login, bot.token(CODE)], ['trains-bot', { token: 'never-ends', expiresAt: null, narrowed: false }]);
  bot.refused(CODE, 'never-ends');
  assert.deepEqual(told, ['never-ends']);
  assert.equal(factoryAccount({ ...github, own: undefined }), null);
});

/** Each line of a script outside the App's own places that imports it or names its setting. @param {readonly string[]} files @param {(file: string) => string} read */
const strays = (files, read) =>
  files
    .filter((f) => (/\.(?:[cm]?[jt]s|sh|html)$/.test(f) || /^bin\/[^.]+$/.test(f)) && !/(?:^|\/)(?:test|node_modules)\//.test(f))
    .filter((f) => !/^(?:lib\/code-host\/github\/|train\/setup\/steps\/35-github-app\.mjs$|train\/setup\/github-app\/|lib\/settings\.mjs$)/.test(f))
    .flatMap((f) => read(f).split('\n').filter((line) => /github\/app\/|RT_GITHUB_APP_FILE|\bgithubAppFile\b/.test(line)).map((line) => `${f}: ${line.trim()}`));

// protects: a tool that asks for an App, which another host never has (integration)
test('[2959-d297f4] no file but GitHub\'s own, the setup\'s step and the settings imports the App or reads its setting', () => {
  const planted = new Map([
    ['train/x.mjs', "import { ownAccount } from '../lib/code-host/github/app/account.mjs';"],
    ['lib/code-host/hosts.mjs', "import('./github/app/token.mjs')"],
    ['train/y.sh', 'echo "$RT_GITHUB_APP_FILE"'],
    ['quality/z.mjs', "settings.get('githubAppFile')"],
    ['lib/code-host/github/gh/run.mjs', "import '../app/token.mjs'; // github/app/"],
    ['train/setup/steps/35-github-app.mjs', 'RT_GITHUB_APP_FILE'],
  ]);
  assert.deepEqual(strays([...planted.keys()], (f) => String(planted.get(f))).map((s) => s.split(':')[0]), ['train/x.mjs', 'lib/code-host/hosts.mjs', 'train/y.sh', 'quality/z.mjs']);
  const root = systemRoot();
  const files = treeFiles(root);
  assert.ok(files.includes('lib/code-host/hosts.mjs'), 'the tree is read');
  assert.deepEqual(strays(files, (f) => fs.readFileSync(path.join(root, f), 'utf8')), []);
});

// protects: an installation with no App that starts to ask, to keep or to refuse something (process)
test('[2959-ef1bcf] with RT_GITHUB_APP_FILE unset there is no account, no request and no cache, and the product file may not set it', async (t) => {
  const github = await githubApp(t);
  const { RT_GITHUB_APP_FILE: _, ...env } = github.env;
  for (const unset of [env, { ...env, RT_GITHUB_APP_FILE: ' ' }]) assert.equal(factoryAccount(productHost(), { env: unset }), null);
  assert.equal(factoryAccount(), null, 'this process sets none');
  assert.deepEqual([github.asked(), fs.existsSync(github.cache)], [[], false]);

  const entry = REGISTRY.find((e) => e.variable === 'RT_GITHUB_APP_FILE');
  assert.deepEqual([entry?.scope, entry?.levels], ['machine', ['local']]);
  const dir = path.join(github.dir, 'product');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'rational-trains.product.conf'), `RT_GITHUB_APP_FILE=${github.file}\n`);
  const committed = loadSettings({ env: {}, root: dir, repoRoot: dir, localDir: null });
  assert.throws(() => committed.check(), /RT_GITHUB_APP_FILE is .* a setting of the local level/);
  fs.rmSync(path.join(dir, 'rational-trains.product.conf'));
  fs.writeFileSync(path.join(dir, 'rational-trains.env'), 'RT_GITHUB_APP_FILE=~/app.json\n');
  fs.mkdirSync(String(env.HOME), { recursive: true });
  fs.copyFileSync(github.file, path.join(String(env.HOME), 'app.json'));
  assert.equal(factoryAccount(productHost(), { env, settings: loadSettings({ env: {}, root: dir, repoRoot: dir, localDir: null }) })?.login, 'example-trains[bot]', 'rational-trains.env names it, ~/ the home it is given');
});

// protects: the process that asks printing its token, or a bad request ending in a stack that quotes it (process)
test('the asking process answers on stdout alone', async (t) => {
  const github = await githubApp(t);
  const run = spawnSync(process.execPath, [path.join(systemRoot(), 'lib/code-host/github/app/token.mjs')], { env: github.env, encoding: 'utf8', input: JSON.stringify({ file: github.file, ask: CODE }), timeout: 60_000 });
  assert.deepEqual([run.status, run.stderr, Object.keys(JSON.parse(run.stdout))], [0, '', ['token', 'expiresAt', 'ownedBy']]);
  fs.rmSync(github.cache, { recursive: true });
  fs.writeFileSync(github.cache, 'in the way');
  const unkept = spawnSync(process.execPath, [path.join(systemRoot(), 'lib/code-host/github/app/token.mjs')], { env: github.env, encoding: 'utf8', input: JSON.stringify({ file: github.file, ask: CODE }), timeout: 60_000 });
  assert.match(unkept.stderr, /^== github app: a token is not kept in .* \((?:ENOTDIR|EEXIST)\), so every call asks for its own\n$/);
  assert.equal(JSON.parse(unkept.stdout).token.length, 300);
});
