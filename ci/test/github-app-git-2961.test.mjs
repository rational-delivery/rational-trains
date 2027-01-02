// @ts-check
// A file of its own (#2961): git as the App is one subject, tried against one private remote.
import { FAKE, REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { productHost } from '../../lib/code-host/hosts.mjs';
import { ownGitEnv, ownGitWords, takeOwnGit } from '../../lib/code-host/own-git.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { withoutSecrets } from '../../train/lane-exec.mjs';
import { ORIGIN, appMachine } from './fixtures/app-machine.mjs';

const OWN_GIT = path.join(systemRoot(), 'lib/code-host/own-git.mjs');
const SECRET = `${['gh', 'p_'].join('')}${'THEIRS'.repeat(6)}`;
const OTHER = `https://github.com/${FAKE.repoOwner}/other.git`;

/** The pairs an environment gives git. @param {Record<string, string | undefined>} env @returns {[string, string][]} */
const pairsOf = (env) => Array.from({ length: Number(env.GIT_CONFIG_COUNT ?? 0) }, (_, i) => [String(env[`GIT_CONFIG_KEY_${i}`]), String(env[`GIT_CONFIG_VALUE_${i}`])]);
/** @param {[string, string][]} pairs */
const given = (pairs) => ({ GIT_CONFIG_COUNT: String(pairs.length), ...Object.fromEntries(pairs.flatMap(([k, v], i) => [[`GIT_CONFIG_KEY_${i}`, k], [`GIT_CONFIG_VALUE_${i}`, v]])) });

// protects: a push or a fetch of the factory's with the person's login, and the person's own push with the App's (process)
test("[2961-94ddb9] the factory's git signs in as the App, the person's in the same checkout as the person, and no token is kept or shown", async (t) => {
  const m = await appMachine(t);
  const before = fs.readFileSync(path.join(m.checkout, '.git/config'), 'utf8');
  const env = ownGitEnv({ env: m.env, cwd: m.checkout });
  for (const args of [['fetch', '-q', 'origin'], ['push', '-q', 'origin', 'HEAD:refs/heads/feat/1-x']]) {
    const r = m.run(m.checkout, 'git', args, { ...env, GIT_TRACE: '1', GIT_TRACE_CURL: '1' });
    assert.equal(r.status, 0, r.stderr);
    for (const { password } of m.remote.signedIn()) assert.ok(!r.stderr.includes(password), 'in no argument git runs with');
    assert.deepEqual(m.who(), [`app ${args[0]}`]);
  }
  const { token } = JSON.parse(fs.readFileSync(path.join(m.github.cache, String(fs.readdirSync(m.github.cache).find((f) => f.endsWith('.json')))), 'utf8'));
  assert.ok(!JSON.stringify(env).includes(token));
  assert.ok(!JSON.stringify(env).includes('car-identity'), "a gh call beside it is the App's too, never taken for a car's own");
  assert.equal(fs.readFileSync(path.join(m.checkout, '.git/config'), 'utf8'), before);
  assert.equal(m.git(m.remote.bare, 'log', '-1', '--format=%an <%ae>', 'feat/1-x'), 'A Person <person@example.invalid>', 'a commit keeps its author');

  assert.equal(m.run(m.checkout, 'git', ['push', '-q', 'origin', 'HEAD:refs/heads/theirs'], m.shell).status, 0);
  assert.deepEqual(m.who(), ['person push']);
  assert.equal(m.run(m.checkout, 'git', ['ls-remote', OTHER], env).status, 128, 'no such repository');
  assert.deepEqual(m.who(), ['person fetch'], 'another repository is still theirs');
});

// protects: the person's key used by a checkout whose remote, or whose own rewrite, is over ssh (process)
test('an ssh remote of the product is read over https, by whatever name its host has, and another repository stays as it was', async (t) => {
  const m = await appMachine(t);
  const fetch = (/** @type {string} */ remote) => m.run(m.checkout, 'git', ['fetch', '-q', remote], ownGitEnv({ env: m.env, cwd: m.checkout }));
  for (const url of [`git@github.com:${REPO}.git`, `git@github.com:${REPO}`, `ssh://git@github.com/${REPO}.git`, `github-work:${REPO}.git`, `ssh://git@ssh.github.com:443/${REPO}.git`, `https://github.com/${REPO.toUpperCase()}`, `https://someone@github.com/${REPO}.git`]) {
    m.git(m.checkout, 'remote', 'set-url', 'origin', url);
    const r = fetch('origin');
    // The stand-in's folders are as a file system reads a name; GitHub reads it in any case.
    if (!/EXAMPLE/.test(url)) assert.equal(r.status, 0, `${url}: ${r.stderr}`);
    assert.deepEqual(m.who(), ['app fetch'], url);
  }
  m.git(m.checkout, 'remote', 'set-url', 'origin', ORIGIN);
  assert.equal(fetch(`git@github.com:${REPO}.git`).status, 0, 'an address no remote has');
  assert.deepEqual(m.who(), ['app fetch']);
  for (const url of [`git@gitlab.invalid:${REPO}.git`, `gitlab-work:${REPO}.git`]) {
    m.git(m.checkout, 'remote', 'set-url', 'origin', url);
    assert.match(fetch('origin').stderr, /ssh was asked/, `${url}: another host's repository of the same name`);
  }
  m.git(m.checkout, 'remote', 'set-url', 'origin', ORIGIN);
  for (const kind of ['insteadOf', 'pushInsteadOf']) m.git(m.checkout, 'config', `url.git@github.com:.${kind}`, 'https://github.com/');
  const env = ownGitEnv({ env: m.env, cwd: m.checkout });
  assert.equal(m.run(m.checkout, 'git', ['push', '-q', 'origin', 'HEAD:refs/heads/feat/2-y'], env).status, 0);
  assert.deepEqual(m.who(), ['app push']);
  assert.match(m.run(m.checkout, 'git', ['fetch', OTHER], env).stderr, /ssh was asked/);
});

// protects: a repository whose name begins as the product's read over https with the App's user, where no helper answers (process)
test('[2961-12101b] where the product has no .git in its address, a repository whose name begins the same goes where it went', async (t) => {
  const m = await appMachine(t);
  const sibling = `https://github.com/${REPO}-ui.git`;
  const run = (/** @type {string[]} */ ...args) => m.run(m.checkout, 'git', args, ownGitEnv({ env: m.env, cwd: m.checkout }));
  m.git(m.checkout, 'remote', 'set-url', 'origin', `https://github.com/${REPO}`);
  assert.equal(run('fetch', '-q', 'origin').status, 0);
  assert.deepEqual(m.who(), ['app fetch']);
  assert.equal(run('ls-remote', '--get-url', sibling).stdout, `${sibling}\n`);
  m.git(m.checkout, 'remote', 'set-url', 'origin', `git@github.com:${REPO}`);
  m.git(m.checkout, 'remote', 'add', 'ui', `git@github.com:${REPO}-ui.git`);
  m.git(m.checkout, 'config', 'url.git@github.com:.pushInsteadOf', 'git@github.com:');
  assert.equal(run('push', '-q', 'origin', 'HEAD:refs/heads/feat/4-w').status, 0);
  assert.deepEqual(m.who(), ['app push']);
  for (const args of [['fetch', 'ui'], ['push', 'ui', 'HEAD']]) assert.match(run(...args).stderr, /ssh was asked/);
  m.git(m.checkout, 'config', `url.https://${SECRET}@github.com/${FAKE.repoOwner}/.insteadOf`, `git@github.com:${FAKE.repoOwner}/`);
  assert.ok(!ownGitWords({ env: m.env, cwd: m.checkout }).join(' ').includes(SECRET), 'a login in the rule is in no word');
});

// protects: a long process's push with a token that ran out, or a refused one asked for for ever (process)
test('[2961-dc2ecc] a push begun after the first token has run out carries a new one, and so does one after GitHub refused it', async (t) => {
  const m = await appMachine(t, { world: { lifeMs: 290_000 } });
  const env = ownGitEnv({ env: m.env, cwd: m.checkout });
  const push = (/** @type {string} */ branch) => m.run(m.checkout, 'git', ['push', '-q', 'origin', `HEAD:refs/heads/${branch}`], env);
  const carried = () => {
    const tokens = [...new Set(m.remote.signedIn().map((r) => r.password))];
    m.remote.forget();
    return tokens;
  };
  assert.equal(push('a').status, 0);
  const [first] = carried();
  m.github.set({});
  assert.equal(push('b').status, 0);
  const [second] = carried();
  assert.notEqual(second, first, 'under five minutes of it were left');
  assert.equal(push('c').status, 0);
  assert.deepEqual(carried(), [second]);

  m.remote.dead(second);
  assert.notEqual(push('d').status, 0);
  assert.deepEqual(carried(), [second]);
  assert.equal(push('d').status, 0);
  assert.ok(!carried().includes(second), 'a refused token is asked for no more');
});

// protects: a push of a workflow GitHub refuses, or every token carrying the right to change one (process)
test('[2961-c36491] a push asks for the workflows permission only where it changes a workflow, and a fetch for reading alone', async (t) => {
  const m = await appMachine(t);
  const env = ownGitEnv({ env: m.env, cwd: m.checkout });
  const rights = (/** @type {string[]} */ ...args) => {
    const r = m.run(m.checkout, 'git', args, env);
    assert.equal(r.status, 0, r.stderr);
    const [asked] = m.remote.signedIn();
    m.remote.forget();
    return m.github.given(asked.password);
  };
  const [read, write, workflows] = [{ contents: 'read' }, { contents: 'write' }, { contents: 'write', workflows: 'write' }];
  assert.deepEqual(rights('fetch', '-q', 'origin'), read);
  m.git(m.checkout, 'switch', '-qc', 'feat/1-plain');
  m.commit(m.checkout, { 'a.txt': '1\n' });
  assert.deepEqual(rights('push', '-q', 'origin', 'feat/1-plain'), write);
  m.git(m.checkout, 'switch', '-qc', 'feat/2-ci', 'main');
  m.commit(m.checkout, { [m.WORKFLOW]: 'on: pull_request\n' });
  assert.deepEqual(rights('push', '-q', '-u', 'origin', 'feat/2-ci'), workflows);
  m.commit(m.checkout, { 'b.txt': '2\n' });
  assert.deepEqual(rights('push', '-q'), write, 'the workflow is there already');
  assert.deepEqual(rights('push', '-q', 'origin', 'feat/1-plain:refs/heads/again'), write, 'of the branch named, whatever is checked out');

  m.git(m.checkout, 'switch', '-q', 'feat/1-plain');
  m.git(m.checkout, 'merge', '-q', '--no-edit', 'feat/2-ci');
  assert.deepEqual(rights('push', '-q', 'origin', 'HEAD:refs/heads/feat/1-plain'), workflows, "a merge brings another branch's");
  assert.deepEqual(rights('-C', '.', '-c', 'core.quotePath=off', 'push', '-q', 'origin', '--delete', 'feat/2-ci'), write);
});

// protects: git signing in with a person's password, or a header's, where a check looked only at its helpers (process)
test('[2961-12101b] a remote, a rewrite or a header that signs in refuses before the network with no secret in the line, and what is not for the product is kept', async (t) => {
  const m = await appMachine(t);
  const config = path.join(m.checkout, '.git/config');
  const clean = fs.readFileSync(config, 'utf8');
  const withPassword = `https://someone:${SECRET}@github.com/`;
  /** @type {[string, string, RegExp][]} */
  const held = [
    ['remote.origin.pushurl', `${withPassword}${REPO}.git`, /remote\.origin\.pushurl carries a password \(https:\/\/<redacted>@github\.com\/example-owner\/example-repo\.git\)/],
    [`url.${withPassword}.insteadOf`, 'https://github.com/', /url\.https:\/\/<redacted>@github\.com\/\.insteadof rewrites a URL to one that carries a password/],
    [`url.${withPassword}.pushInsteadOf`, 'git@github.com:', /pushinsteadof rewrites a URL/],
    [`url.${withPassword}${REPO}.insteadOf`, 'product:', /insteadof rewrites a URL/],
    ['http.extraHeader', `Authorization: Basic ${SECRET}`, /http\.extraheader sends an Authorization header/],
    ['http.https://github.com/.extraHeader', `AUTHORIZATION: bearer ${SECRET}`, /http\.https:\/\/github\.com\/\.extraheader sends/],
    [`http.https://*.com/${REPO.toUpperCase()}.extraHeader`, `Authorization: ${SECRET}`, /extraheader sends/],
  ];
  const refused = (/** @type {Record<string, string | undefined>} */ env, /** @type {RegExp} */ said) => {
    const r = m.run(m.checkout, process.execPath, [OWN_GIT, 'git', 'fetch', 'origin'], env);
    assert.equal(r.status, 1, String(said));
    assert.match(r.stderr, said);
    assert.match(r.stderr, /^git does not go out as the factory's account: .*: take it out\n$/);
    assert.ok(!r.stderr.includes(SECRET), 'never printed');
    assert.deepEqual(m.who(), [], 'nothing was asked');
  };
  const inThis = (/** @type {Record<string, string | undefined>} */ env) => ownGitEnv({ env, cwd: m.checkout });
  for (const [key, value, said] of held) {
    if (value === 'product:') m.git(m.checkout, 'remote', 'set-url', 'origin', 'product:.git');
    m.git(m.checkout, 'config', key, value);
    assert.throws(() => inThis(m.env), (/** @type {Error} */ e) => said.test(e.message) && !e.message.includes(SECRET), key);
    fs.writeFileSync(config, clean);
    if (value !== 'product:') assert.throws(() => inThis({ ...m.env, ...given([[key, value]]) }), (/** @type {Error} */ e) => said.test(e.message) && !e.message.includes(SECRET), `${key}, inherited`);
  }
  for (const pairs of /** @type {[string, string][][]} */ ([
    [[`http.${ORIGIN}.extraHeader`, `Authorization: ${SECRET}`], ['http.extraHeader', '']],
    [['http.https://github.com/.extraHeader', `Authorization: ${SECRET}`], ['http.https://*.com/.extraHeader', '']],
  ])) assert.throws(() => inThis({ ...m.env, ...given(pairs) }), /extraheader sends/, 'git passes over an empty header less specific than one it took');
  assert.throws(() => inThis({ ...m.env, ...given([[`url.git@github.com:${REPO}.git.insteadOf`, ORIGIN]]) }), /url\.git@github\.com:\S+\.insteadof leads the product's repository elsewhere before the App's own rule can: take it out$/);
  refused({ ...m.env, ...given([['http.extraHeader', `Authorization: Basic ${SECRET}`]]) }, /http\.extraheader sends/);
  refused({ ...m.env, GIT_CONFIG_PARAMETERS: `'url.${withPassword}.insteadof'='https://github.com/'` }, /insteadof rewrites/);
  assert.throws(() => inThis({ ...m.env, GIT_CONFIG_COUNT: 'many' }), /could not be read/);

  /** @type {[string, string][]} */
  const others = [
    [`url.${withPassword}someone/.insteadOf`, 'https://github.com/someone/'],
    ['http.extraHeader', `Authorization: ${SECRET}`],
    ['http.extraHeader', ''],
    [`http.${ORIGIN}.extraHeader`, `Authorization: ${SECRET}`],
    [`http.${ORIGIN}.extraHeader`, ''],
    ['http.https://example.invalid/.extraHeader', `Authorization: ${SECRET}`],
    [`http.https://github.com/${REPO}-docs.extraHeader`, `Authorization: ${SECRET}`],
    ['http.extraHeader', 'X-Trace: 1'],
    ['core.quotePath', 'off'],
  ];
  const env = inThis({ ...m.env, ...given(others) });
  assert.deepEqual(pairsOf(env).slice(0, others.length), others);
  assert.equal(m.run(m.checkout, 'git', ['fetch', '-q', 'origin'], env).status, 0);
  assert.deepEqual(m.who(), ['app fetch']);
  m.git(m.checkout, 'config', 'http.extraHeader', 'Authorization: Basic cGVyc29uOnRoZWlycw==');
  assert.equal(m.run(m.checkout, 'git', ['push', '-q', 'origin', 'HEAD:refs/heads/theirs'], m.shell).status, 0, 'their own push is refused nothing');
  assert.deepEqual(m.who(), ['person push']);
});

// protects: the person's helper asked once the App gives no token, so a write goes out under their name (process)
test('with no token git stops and says why, and asks nobody else', async (t) => {
  const m = await appMachine(t, { world: { permissions: { metadata: 'read' } } });
  const r = m.run(m.checkout, 'git', ['push', 'origin', 'HEAD:refs/heads/x'], ownGitEnv({ env: m.env, cwd: m.checkout }));
  assert.equal(r.status, 128);
  assert.match(r.stderr, /^== git as the factory's account: the GitHub App example-trains was not given contents: write on example-owner\/example-repo: /m);
  assert.match(r.stderr, /told us to quit/);
  assert.deepEqual(m.who(), []);
});

// protects: a parent's pairs piling up in each child's environment, or lost names of a count git then refuses (integration)
test('a child that takes the environment again holds each pair once, and one stripped of its keys holds no count', async (t) => {
  const m = await appMachine(t);
  const once = ownGitEnv({ env: { ...m.env, ...given([['core.abbrev', '12']]) }, cwd: m.checkout });
  assert.deepEqual(pairsOf(ownGitEnv({ env: once, cwd: m.checkout })).toSorted(), pairsOf(once).toSorted());
  const taken = { ...m.env };
  takeOwnGit({ env: taken, cwd: m.checkout });
  assert.deepEqual(ownGitWords({ env: once, cwd: m.checkout }), pairsOf(taken).map(([k, v]) => `git-config=${k}=${v}`), 'what the environment held is in no word');
  assert.equal(m.run(m.checkout, 'git', ['status'], withoutSecrets(once)).status, 0);
});

// protects: a second host's tool stopped, or its environment rebuilt, for lack of a part it may leave out (unit)
test('[2961-201ada] the host chosen gives the environment, and one with no such part leaves it as it was given', () => {
  const github = productHost();
  const account = { login: 'trains-bot', token: () => ({ token: 't', expiresAt: null, narrowed: false }), refused: () => {} };
  const env = { HOME: '/home/x', GIT_CONFIG_COUNT: '0' };
  /** @type {unknown[]} */
  const asked = [];
  const settings = { get: (/** @type {string} */ key) => ({ repoOwner: 'o', repoName: 'r' })[key] ?? null };
  const ask = (/** @type {import('../../lib/code-host/hosts.mjs').Adapter['own']} */ own) => ownGitEnv({ env, settings, cwd: '/work', host: { ...github, own } });
  assert.deepEqual(ask(() => ({ ...account, gitEnv: (o) => (asked.push(o), { ...env, GIT_CONFIG_COUNT: '1' }) })), { ...env, GIT_CONFIG_COUNT: '1' });
  assert.deepEqual(asked, [{ repo: 'o/r', cwd: '/work' }]);
  for (const own of [undefined, () => null, () => account]) assert.equal(ask(own), env);
  const nameless = { env, settings: { get: () => null }, host: { ...github, own: () => ({ ...account, gitEnv: () => assert.fail('asked for no repository') }) } };
  assert.throws(() => ownGitEnv(nameless), /RT_REPO_OWNER and RT_REPO_NAME do not both name/);
  assert.equal(ownGitEnv({ ...nameless, unread: true }), env);
});

// protects: an installation with no App whose git is given something it never had (process)
test('[2961-c8ad79] with RT_GITHUB_APP_FILE unset the environment is the one given and git goes as the person', async (t) => {
  const m = await appMachine(t);
  const settings = { env: m.shell, cwd: m.checkout };
  assert.equal(ownGitEnv(settings), m.shell);
  assert.deepEqual(ownGitWords(settings), []);
  m.git(m.checkout, 'config', 'http.extraHeader', `X-Key: ${SECRET}`);
  const r = m.run(m.checkout, process.execPath, [OWN_GIT, 'git', 'fetch', '-q', 'origin'], m.shell);
  assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', '']);
  assert.deepEqual(m.who(), ['person fetch']);
  assert.equal(m.run(m.checkout, process.execPath, [OWN_GIT, 'sh', '-c', 'exit 7'], m.shell).status, 7);
});
