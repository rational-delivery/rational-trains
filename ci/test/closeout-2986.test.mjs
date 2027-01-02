// @ts-check
// A file of its own, named by the car's plan (#2986): what the locked closeout-*-2986 files, which are another session's, leave to the developer.
import { NAMES_ENV, REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

import { hostnameIn, repoOfCall } from '../../lib/code-host/github/gh/calls.mjs';
import { ghRun } from '../../lib/code-host/github/gh/run.mjs';
import { own } from '../../lib/code-host/github/own.mjs';
import { heldBeside, ownGitEnv, WORDS_TAKEN } from '../../lib/code-host/own-git.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { appMachine } from './fixtures/app-machine.mjs';
import { githubApp } from './fixtures/github-app.mjs';

const HELPER = path.join(systemRoot(), 'lib/code-host/github/app/credential.mjs');
const SSH = `git@github.com:${REPO}`;
const WRITE = { contents: 'write' };
const WORKFLOWS = { ...WRITE, workflows: 'write' };

/** @typedef {[string, string]} Pair */
/** @param {Pair[]} pairs */
const given = (pairs) => ({ GIT_CONFIG_COUNT: String(pairs.length), ...Object.fromEntries(pairs.flatMap(([k, v], i) => [[`GIT_CONFIG_KEY_${i}`, k], [`GIT_CONFIG_VALUE_${i}`, v]])) });

// protects: a search for an address, or a word after --, sent as the person's (unit)
test('[2986-7c04de] a search\'s words name no repository, and after -- a word is no option', () => {
  /** @type {[string | null, string[]][]} */
  const cases = [
    [null, ['search', 'issues', 'https://forge.example/a/b']], ['a/b', ['search', 'issues', 'https://forge.example/c/d', '--repo', 'a/b']],
    ['a/b', ['issue', 'view', '--', 'https://github.com/a/b/issues/5']], [null, ['issue', 'view', '--', '--repo=c/d']], ['a/b', ['issue', 'view', '-R', 'a/b', '--', '-Rc/d']],
    ['a/b', ['api', '--', 'repos/a/b', '--hostname=forge.example']],
  ];
  for (const [repo, args] of cases) assert.equal(repoOfCall(args), repo, args.join(' '));
  assert.equal(hostnameIn(['auth', 'status', '--hostname', 'forge.example']), 'forge.example');
  assert.equal(hostnameIn(['auth', 'status']), null);
});

// protects: a repository the checkout never names, such as a package's, asked for over https where only ssh has a login (process)
test('[2986-80ea1f] an address that goes on after the product\'s name keeps its own way, named by no remote', async (t) => {
  const m = await appMachine(t);
  const env = ownGitEnv({ env: m.env, cwd: m.checkout });
  const led = (/** @type {string} */ address) => m.run(m.checkout, 'git', ['ls-remote', '--get-url', address], env).stdout.trim();
  for (const address of [`${SSH}-other`, `${SSH}_2.git`, `${SSH}.js.git`, `ssh://git@github.com/${REPO}-other.git`]) assert.equal(led(address), address);
  assert.equal(led(SSH), `https://github.com/${REPO}`);
  m.git(m.checkout, 'config', 'url.git@github.com:.insteadOf', 'https://github.com/');
  const person = ownGitEnv({ env: m.env, cwd: m.checkout });
  assert.equal(m.run(m.checkout, 'git', ['fetch', '-q', `https://github.com/${REPO}`], person).status, 0);
  assert.deepEqual(m.who(), ['app fetch'], "the https address with no .git, under a rule of the person's to ssh");
});

// protects: a push of a workflow refused by GitHub each time, or the right asked for by a push that brings none (process)
test('[2986-3ee248] a push is read as git reads it: a target the configuration maps, every branch but those left out, a tag, an address', async (t) => {
  const m = await appMachine(t);
  const push = (/** @type {string[]} */ ...args) => {
    const r = m.run(m.checkout, 'git', ['push', '-q', ...args], ownGitEnv({ env: m.env, cwd: m.checkout }));
    assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`);
    const rights = m.remote.signedIn().map((s) => m.github.given(s.password));
    m.remote.forget();
    return rights.at(-1);
  };
  m.git(m.checkout, 'switch', '-qc', 'ci');
  m.commit(m.checkout, { [m.WORKFLOW]: 'on: pull_request\n' });
  m.git(m.checkout, 'tag', 'v1');
  m.git(m.checkout, 'switch', '-qc', 'plain', 'main');
  assert.deepEqual(push('--all', 'origin'), WORKFLOWS);
  m.git(m.checkout, 'update-ref', '-d', 'refs/remotes/origin/ci');
  m.git(m.checkout, 'remote', 'add', 'upstream', 'https://github.com/someone/else.git');
  m.git(m.checkout, 'update-ref', 'refs/remotes/upstream/ci', 'ci');
  assert.deepEqual(push('origin', 'refs/heads/*:refs/heads/*', '^refs/heads/ci'), WRITE, 'the one branch that brings it is left out');
  assert.deepEqual(push('origin', ':'), WORKFLOWS, 'every branch that both have');
  m.git(m.checkout, 'update-ref', '-d', 'refs/remotes/origin/ci');
  assert.deepEqual(push('origin', 'tag', 'v1'), WORKFLOWS);
  assert.deepEqual(push(`https://github.com/${REPO}.git`, 'plain:refs/heads/by-address'), WRITE, 'the branches known of it are its remote\'s');

  m.git(m.checkout, 'update-ref', 'refs/remotes/origin/ci', 'ci');
  m.git(m.checkout, 'config', 'remote.origin.push', 'refs/heads/plain:refs/heads/ci-too');
  m.git(m.remote.bare, 'branch', 'ci-too', 'main');
  m.git(m.checkout, 'update-ref', 'refs/remotes/origin/ci-too', 'ci');
  m.commit(m.checkout, { 'a.txt': '1\n' });
  assert.deepEqual(push('origin', 'plain'), WORKFLOWS, 'against the branch it is mapped to, whose workflow is another');
  m.git(m.checkout, 'config', '--unset', 'remote.origin.push');
  m.git(m.checkout, 'config', 'push.default', 'upstream');
  m.git(m.checkout, 'config', 'branch.plain.remote', 'origin');
  m.git(m.checkout, 'config', 'branch.plain.merge', 'refs/heads/up');
  m.git(m.remote.bare, 'branch', 'up', 'main');
  m.git(m.checkout, 'update-ref', 'refs/remotes/origin/up', 'ci');
  assert.deepEqual(push(), WORKFLOWS, 'against its upstream');
  m.git(m.checkout, 'update-ref', 'refs/remotes/origin/up', 'main');
  m.commit(m.checkout, { 'a.txt': '2\n' });
  assert.deepEqual(push(), WRITE);
  m.git(m.checkout, 'update-ref', 'refs/remotes/origin/up', 'ci');
  assert.deepEqual(push('origin', 'plain'), WORKFLOWS, 'git maps a branch that is named to its upstream too');

  const asked = spawnSync(process.execPath, [HELPER, '--repo', REPO, '--file', m.github.file, 'get'], { cwd: m.checkout, env: m.env, encoding: 'utf8', input: 'protocol=https\nhost=github.com\n' });
  assert.deepEqual(m.github.given(String(/^password=(.*)$/m.exec(asked.stdout)?.[1])), WORKFLOWS, 'with no git command found, what it sends cannot be told');
});

// protects: a person's login, or their key, in force for a whole session, or another's configuration lost with it (process)
test('[2986-9dc45c] of what a tmux server holds, what would sign in to the product goes and the rest stays', async (t) => {
  const m = await appMachine(t);
  const env = ownGitEnv({ env: m.env, cwd: m.checkout });
  const words = Array.from({ length: Number(env.GIT_CONFIG_COUNT) }, (_, i) => `git-config=${env[`GIT_CONFIG_KEY_${i}`]}=${env[`GIT_CONFIG_VALUE_${i}`]}`);
  const password = `https://someone:${'PASSWORD'}@github.com/`;
  /** @type {Pair[]} */
  const out = [
    ['http.extraHeader', 'Authorization: Basic x'], [`http.https://github.com/${REPO}.git.extraHeader`, 'authorization: x'], [`url.${password}.insteadOf`, 'https://github.com/'],
    [`url.${password}.pushInsteadOf`, 'https://github.com/'], ['remote.origin.pushurl', `${password}${REPO}.git`], ['url.git@github.com:.insteadOf', 'https://github.com/'],
  ];
  /** @type {Pair[]} */
  const stay = [
    ['http.https://forge.example/.extraHeader', "Authorization: it's\ntheirs $(exit 3)"], [`http.https://github.com/${REPO}-docs.extraHeader`, 'Authorization: x'], ['http.extraHeader', 'X-Trace: 1'],
    [`url.${password}someone/.insteadOf`, 'https://github.com/someone/'], ['core.abbrev', '12'],
  ];
  for (const pair of out) assert.deepEqual(heldBeside(given([pair]), words).out, [{ key: pair[0], value: pair[1] }], pair[0]);
  assert.deepEqual(heldBeside({ ...given(stay) }, words).out, []);
  assert.deepEqual(heldBeside(env, words).out, [], "the factory's own, which a server it started holds");

  const dump = 'process.stdout.write(JSON.stringify([process.env, process.argv.slice(1)]))';
  const start = (/** @type {Record<string, string | undefined>} */ more) => spawnSync('bash', ['-c', `${WORDS_TAKEN}exec "$0" "$@"`, 'env', ...words, process.execPath, '-e', dump, 'a word'], { env: { ...m.shell, ...more }, encoding: 'utf8' });
  const r = start({ ...given([out[0], ...stay, out[2]]), GIT_CONFIG_PARAMETERS: `'http.extraheader'='Authorization: x'`, RT_PRODUCT_ROOT: '/nowhere' });
  assert.equal(r.status, 0, r.stderr);
  const [seen, argv] = JSON.parse(r.stdout);
  const pairs = Array.from({ length: Number(seen.GIT_CONFIG_COUNT) }, (_, i) => [seen[`GIT_CONFIG_KEY_${i}`], seen[`GIT_CONFIG_VALUE_${i}`]]);
  assert.deepEqual(pairs.slice(0, stay.length), stay);
  assert.deepEqual(pairs.slice(stay.length).map(([k, v]) => `git-config=${k}=${v}`), words);
  assert.deepEqual([argv, seen.GIT_CONFIG_PARAMETERS, Object.keys(seen).filter((name) => /^GIT_CONFIG_KEY_/.test(name)).length], [['a word'], undefined, pairs.length]);
  assert.match(r.stderr, /http\.extraHeader, which the tmux server's environment holds, is left out/);
  assert.match(r.stderr, /url\.https:\/\/<redacted>@github\.com\/\.insteadOf/);
  assert.ok(!r.stderr.includes('PASSWORD') && !r.stderr.includes('Basic'));
});

// protects: a car's gh call stopped by an App that no longer reads, or its git by a setting it was handed in another form (unit)
test('[2986-7d6aea] [2986-2329f4] a car\'s call goes on where the App is gone, and a plain path is handed on as it is', async (t) => {
  const github = await githubApp(t);
  const home = own({ env: { ...github.env, ...NAMES_ENV, HOME: github.dir, RT_GITHUB_APP_FILE: '~/app.json' } });
  assert.equal(home?.found?.RT_GITHUB_APP_FILE, github.file, 'whatever HOME a command of the car is given');
  const found = JSON.stringify({ RT_GITHUB_APP_FILE: path.join(github.dir, 'gone.json') });
  const line = `!env -u RT_PRODUCT_ROOT '/node' '/x/train/car-identity.mjs' credential --repo '${REPO}' --host 'github.com' --rights '{"code":"write"}' --found '${found}'`;
  const env = { ...github.env, ...NAMES_ENV, GH_TOKEN: 'a-cars-token', ...given([['credential.helper', line]]) };
  assert.equal(ghRun(['issue', 'view', '5'], { env, limitDir: null, run: /** @type {any} */ (() => 'read') }), 'read');
});
