import { FAKE, NAMES_ENV } from '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ENV_FILE, PRODUCT_FILE, REPO_ROOT, OLD_MACHINE_NAMES } from '../../lib/settings.mjs';
import { repoOf } from '../../lib/code-host/remotes.mjs';
import { passwordUrls } from '../../lib/git-credentials.mjs';
import { carIdentity, checkReport, credentialAnswer, credentialLeaks, ghRefusal, ghRepos, hookScript, KNOWN_SECRETS, laneEnv, pushRefusals, readToken, secretNames, SELF } from '../../train/car-identity.mjs';

import { conductorCommand, config } from '../../train/dispatch.mjs';
import { copySystem } from '../../ci/test/fixtures/product.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO = `${FAKE.repoOwner}/${FAKE.repoName}`;
const TOKEN = `github_pat_${'FAKE0'.repeat(12)}`;
const MAINTAINER = `ghp_${'MAINT'.repeat(8)}`;
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const write = (file, text, mode) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, mode == null ? undefined : { mode });
  if (mode != null) fs.chmodSync(file, mode);
};

const box = (() => {
  const dir = tmp('rt-1463-');
  const checkout = path.join(dir, 'checkout');
  copySystem(path.join(checkout, 'rational-trains'));
  fs.mkdirSync(path.join(checkout, '.git'));
  fs.copyFileSync(path.join(REPO_ROOT, PRODUCT_FILE), path.join(checkout, PRODUCT_FILE));
  const home = path.join(dir, 'home');
  // The developer's own git: a helper that would hand out the developer's token for github.com, url-scoped as
  // `gh auth setup-git` writes it. Under the car identity it must never be asked.
  const asked = path.join(dir, 'maintainer-helper-asked');
  write(path.join(home, '.gitconfig'), `[user]\n\tname = Dev\n\temail = dev@example.invalid\n[credential "https://github.com"]\n\thelper =\n\thelper = !touch '${asked}'; echo username=dev; echo password=${MAINTAINER}; true\n`);
  const tokenFile = path.join(home, 'car-token');
  write(tokenFile, `${TOKEN}\n`, 0o600);
  const bare = path.join(dir, 'remote.git');
  const work = path.join(dir, 'work');
  const g = (cwd, ...args) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home } });
    assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  g(dir, 'init', '-q', '--bare', bare);
  g(dir, 'init', '-q', '-b', 'main', work);
  g(work, 'commit', '-q', '--allow-empty', '-m', 'one');
  g(work, 'branch', 'feat/1-x');
  g(work, 'remote', 'add', 'origin', `https://github.com/${REPO}.git`);
  // The remote GitHub would be is a folder here: git rewrites the URL before it connects, so nothing leaves the box.
  g(work, 'config', `url.file://${bare}.insteadOf`, `https://github.com/${REPO}.git`);
  const chained = path.join(dir, 'repo-hook-ran');
  write(path.join(work, '.git', 'hooks', 'pre-push'), `#!/bin/sh\ncat > '${chained}'\n`, 0o755);
  return { dir, checkout, home, asked, tokenFile, bare, work, chained, cli: path.join(checkout, 'rational-trains', 'train', 'car-identity.mjs'), g };
})();
after(() => fs.rmSync(box.dir, { recursive: true, force: true }));

const developerEnv = () => {
  const env = { PATH: process.env.PATH, HOME: box.home, TMPDIR: os.tmpdir(), LANG: 'C.UTF-8', ...NAMES_ENV, GH_TOKEN: MAINTAINER, XYZ_CLIENT_SECRET: 'x' };
  for (const name of KNOWN_SECRETS) if (!(name in env)) env[name] = `fake-${name.toLowerCase()}`;
  return env;
};

/** The checkout's rational-trains.env, rewritten for one case: the identity's line, or none. @param {string} text */
const localLevel = (text) => fs.writeFileSync(path.join(box.checkout, ENV_FILE), text);

const cli = (args, { env = developerEnv(), input } = {}) => spawnSync(process.execPath, [box.cli, ...args], { cwd: box.work, encoding: 'utf8', env, input, timeout: 60_000 });
const dumpEnv = ['node', '-e', 'process.stdout.write(JSON.stringify(process.env))'];

test('#1463 off: unset, or under RT_PRODUCT_FACTS=off, a command runs with the environment as it was', () => {
  for (const [how, line, extra] of [
    ['unset', '', {}],
    ['RT_PRODUCT_FACTS=off', `RT_CAR_TOKEN_FILE=${box.tokenFile}\n`, { RT_PRODUCT_FACTS: 'off' }],
  ]) {
    localLevel(line);
    const env = { ...developerEnv(), ...extra };
    const r = cli(['run', '--', ...dumpEnv], { env });
    assert.equal(r.status, 0, `${how}: ${r.stderr}`);
    assert.deepEqual(JSON.parse(r.stdout), env, how);
    const check = cli(['check'], { env });
    assert.equal(check.status, 0, check.stderr);
    assert.match(check.stdout, /^car identity: off /, how);
    assert.match(cli(['status'], { env }).stdout, /^car identity: off /, how);
  }
  assert.equal(carIdentity({ facts: { get: () => null }, repo: () => assert.fail('off asks for no repository') }), null);
});

test('#1463 on: the lane sees the car identity and no secret name, and the check says so', () => {
  localLevel(`RT_CAR_TOKEN_FILE=${box.tokenFile}\n`);
  const r = cli(['run', '--', ...dumpEnv]);
  assert.equal(r.status, 0, r.stderr);
  const seen = JSON.parse(r.stdout);
  assert.equal(seen.GH_TOKEN, TOKEN);
  assert.equal(seen.GH_REPO, REPO);
  assert.deepEqual(secretNames(Object.keys(seen)), []);
  assert.ok(!JSON.stringify(seen).includes(MAINTAINER), "the developer's token is nowhere in it");
  for (const name of ['XYZ_CLIENT_SECRET', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_ACCESS_TOKEN', 'OPENAI_API_KEY', 'SSH_AUTH_SOCK', 'RT_REPO_OWNER']) assert.ok(!(name in seen), name);
  assert.equal(seen.HOME, box.home);
  assert.ok(seen.GH_CONFIG_DIR.startsWith(os.tmpdir()) && !fs.existsSync(seen.GH_CONFIG_DIR), "gh's own empty config, gone after the run");

  const check = cli(['check']);
  assert.equal(check.status, 0, check.stdout + check.stderr);
  assert.match(check.stdout, / GH_TOKEN /);
  assert.match(check.stdout, /no secret name but the car identity's own/);
  assert.ok(!check.stdout.includes(TOKEN) && !check.stdout.includes(MAINTAINER), 'names only, never a value');
  const status = cli(['status']);
  assert.equal(status.stdout, `car identity: on, for ${REPO}, from ${box.tokenFile} (RT_CAR_TOKEN_FILE)\n`);

  const red = checkReport([...Object.keys(seen), 'SUPABASE_SERVICE_ROLE_KEY']);
  assert.equal(red.code, 1);
  assert.match(red.lines.at(-1), /FAILED: secret names a car must not see: SUPABASE_SERVICE_ROLE_KEY$/);
  const lane = laneEnv({ base: developerEnv(), identity: { file: box.tokenFile, repo: REPO }, token: TOKEN, home: '/nowhere' });
  assert.equal(checkReport(Object.keys(lane)).code, 0);
});

test('#1463 on: git gets the token for the one repository, and quits for any other', () => {
  localLevel(`RT_CAR_TOKEN_FILE=${box.tokenFile}\n`);
  fs.rmSync(box.asked, { force: true });
  const fill = (host, p) => cli(['run', '--', 'git', 'credential', 'fill'], { input: `protocol=https\nhost=${host}\npath=${p}\n\n` });
  const ok = fill('github.com', `${REPO}.git`);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, new RegExp(`^username=x-access-token\npassword=${TOKEN}$`, 'm'));
  for (const [host, p] of [['github.com', `${FAKE.repoOwner}/ratio.git`], ['github.com', 'someone/else.git'], ['example.invalid', `${REPO}.git`]]) {
    const no = fill(host, p);
    assert.notEqual(no.status, 0, `${host}/${p}`);
    assert.match(no.stderr, /car identity: refused: .* is not https:\/\/github\.com\/example-owner\/example-repo, the one repository/);
    assert.match(no.stderr, /told us to quit/);
    assert.ok(!no.stdout.includes('password') && !no.stderr.includes(TOKEN), 'no token for it');
  }
  assert.ok(!fs.existsSync(box.asked), "the developer's helper was never asked");
  assert.match(credentialAnswer({ input: `protocol=http\nhost=github.com\npath=${REPO}.git\n`, repo: REPO, token: () => assert.fail('no token read') }).stdout, /^quit=1$/m);
  assert.match(credentialAnswer({ input: 'protocol=https\nhost=github.com\n', repo: REPO, token: () => assert.fail('no token read') }).stdout, /^quit=1$/m);
});

test('#1463 on: a push to main, or to another repository, is refused with a clear line', () => {
  localLevel(`RT_CAR_TOKEN_FILE=${box.tokenFile}\n`);
  fs.rmSync(box.chained, { force: true });
  const push = (...refs) => cli(['run', '--', 'git', 'push', 'origin', ...refs]);
  const main = push('main');
  assert.notEqual(main.status, 0);
  assert.match(main.stderr, /car identity: push refused: file:\/\/.*remote\.git is not example-owner\/example-repo, the one repository this car's identity pushes to/);
  assert.match(main.stderr, /car identity: push refused: refs\/heads\/main: main is the release's and a train branch the queue's; a car pushes its own branch/);
  const other = push('feat/1-x');
  assert.notEqual(other.status, 0);
  assert.match(other.stderr, /push refused: file:\/\/.* is not example-owner\/example-repo/);
  assert.equal(box.g(box.bare, 'for-each-ref'), '', 'nothing reached the remote');
  assert.ok(!fs.existsSync(box.chained), "the repository's own hook does not run for a refused push");
  const ssh = cli(['run', '--', 'git', 'ls-remote', 'ssh://git@example.invalid/x.git']);
  assert.notEqual(ssh.status, 0);
  assert.match(ssh.stderr, /car identity: SSH is refused/);
  const gh = cli(['run', '--', 'gh', 'pr', 'list', '--repo', 'someone-else/other']);
  assert.equal(gh.status, 1);
  assert.match(gh.stderr, /refused: gh names "someone-else\/other", not example-owner\/example-repo/);
  for (const args of [['push', '--no-verify', 'origin', 'main'], ['push', '--no-veri', 'origin', 'main'], ['-c', 'core.hooksPath=/tmp', 'push', 'origin', 'main'], ['--config-env=core.hooksPath=X', 'push'], ['--config-e=core.hooksPath=X', 'push']]) {
    const round = cli(['run', '--', 'git', ...args]);
    assert.equal(round.status, 1, args.join(' '));
    assert.match(round.stderr, /car identity: refused: .* would step round the car identity's checks/);
  }
  assert.equal(box.g(box.bare, 'for-each-ref'), '', 'still nothing on the remote');
  for (const [args, said] of [
    [['pr', 'merge', '12', '--squash'], /gh pr merge: the merge is the conductor's/],
    [['-R', REPO, 'pr', 'merge', '12'], /gh pr merge/],
    [['api', '-X', 'DELETE', `repos/${REPO}/git/refs/heads/train/x`], /a car deletes nothing/],
    [['api', `repos/${REPO}/pulls/12/merge`, '-X', 'PUT'], /a ref or a merge is not a car's to write/],
    [['api', `repos/${REPO}/git/refs`, '-f', 'ref=refs/heads/main', '-f', 'sha=abc'], /a ref or a merge is not a car's to write/],
    [['secret', 'set', 'X'], /gh secret: not a car's/],
  ]) {
    const no = cli(['run', '--', 'gh', ...args]);
    assert.equal(no.status, 1, args.join(' '));
    assert.match(no.stderr, said, args.join(' '));
  }
  assert.equal(ghRefusal(['pr', 'create', '--base', 'train/0.5.32', '--title', 'x']), null);
  assert.equal(ghRefusal(['api', `repos/${REPO}/pulls/12/comments`, '-f', 'body=x']), null);
  assert.equal(ghRefusal(['api', `repos/${REPO}/git/refs/heads/main`]), null, 'reading a ref is not writing it');
});

test("#1463 the push rule, and the repository's own hook after it", () => {
  const url = `https://github.com/${REPO}.git`;
  const line = (ref, sha = 'a'.repeat(40)) => `refs/heads/x ${sha} ${ref} ${'0'.repeat(40)}`;
  assert.deepEqual(pushRefusals({ url, lines: [line('refs/heads/feat/1463-car-identity')], repo: REPO }), []);
  assert.deepEqual(pushRefusals({ url: `git@github.com:${REPO}.git`, lines: [line('refs/heads/fix/2-y')], repo: REPO }), []);
  for (const ref of ['refs/heads/main', 'refs/heads/master', 'refs/heads/train/0.5.32', 'refs/tags/v1']) assert.equal(pushRefusals({ url, lines: [line(ref)], repo: REPO }).length, 1, ref);
  assert.match(pushRefusals({ url, lines: [line('refs/heads/feat/1-x', '0'.repeat(40))], repo: REPO })[0], /^deleting refs\/heads\/feat\/1-x/);
  assert.match(pushRefusals({ url: `https://github.com/${FAKE.repoOwner}/other.git`, lines: [], repo: REPO })[0], /is not example-owner\/example-repo/);

  fs.rmSync(box.chained, { force: true });
  const hookDir = tmp('rt-1463-hook-');
  try {
    const hook = path.join(hookDir, 'pre-push');
    write(hook, hookScript({ repo: REPO, chain: path.join(box.work, '.git', 'hooks') }).replace(SELF, box.cli), 0o755);
    const env = { PATH: process.env.PATH, HOME: box.home };
    const allowed = `${line('refs/heads/feat/1-x')}\n`;
    const ran = spawnSync(hook, ['origin', url], { encoding: 'utf8', env, input: allowed });
    assert.equal(ran.status, 0, ran.stderr);
    assert.equal(fs.readFileSync(box.chained, 'utf8'), allowed, "the repository's own hook got the same input");
    fs.rmSync(box.chained);
    const refused = spawnSync(hook, ['origin', url], { encoding: 'utf8', env, input: `${line('refs/heads/main')}\n` });
    assert.equal(refused.status, 1);
    assert.ok(!fs.existsSync(box.chained), "a refused push does not reach the repository's own hook");
    const outside = cli(['pre-push', 'origin', url], { env, input: allowed });
    assert.equal(outside.status, 1, 'the check without its repository refuses');
    const helper = cli(['credential', 'get'], { env, input: `protocol=https\nhost=github.com\npath=${REPO}.git\n` });
    assert.equal(helper.stdout, 'quit=1\n', 'the helper without its repository hands out nothing');
  } finally {
    fs.rmSync(hookDir, { recursive: true, force: true });
  }
});

// protects: a car rewrites no pushed history of its own branch, and rt.pushRewrite is no way round it
test('#1503 a car force-pushing its own branch is refused; a fast-forward of it is pushed', () => {
  const url = `https://github.com/${REPO}.git`;
  const base = box.g(box.work, 'rev-parse', 'main');
  const tree = `${base}^{tree}`;
  const pushed = box.g(box.work, 'commit-tree', tree, '-p', base, '-m', 'pushed');
  const next = box.g(box.work, 'commit-tree', tree, '-p', pushed, '-m', 'next');
  const amended = box.g(box.work, 'commit-tree', tree, '-p', base, '-m', 'pushed, amended');
  const hookDir = tmp('rt-1503-hook-');
  try {
    const hook = path.join(hookDir, 'pre-push');
    write(hook, hookScript({ repo: REPO, chain: null }).replace(SELF, box.cli), 0o755);
    const prePush = (local, remote) => spawnSync(hook, ['origin', url], { cwd: box.work, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: box.home }, input: `refs/heads/feat/1-x ${local} refs/heads/feat/1-x ${remote}\n` });
    const ff = prePush(next, pushed);
    assert.equal(ff.status, 0, ff.stderr);
    const forced = prePush(amended, pushed);
    assert.equal(forced.status, 1);
    assert.equal(forced.stderr, 'car identity: push refused: feat/1-x: a force-push would replace commits on the remote; merge, never rewrite pushed history\n');
    const unfetched = prePush(next, 'f'.repeat(40));
    assert.equal(unfetched.status, 1);
    assert.match(unfetched.stderr, /^car identity: push refused: feat\/1-x has commits this clone has not fetched \(fetch first\)/);
  } finally {
    fs.rmSync(hookDir, { recursive: true, force: true });
  }
  localLevel(`RT_CAR_TOKEN_FILE=${box.tokenFile}\n`);
  const rewrite = cli(['run', '--', 'git', '-c', 'rt.pushRewrite=feat/1-x', 'push', '--force-with-lease', 'origin', 'feat/1-x']);
  assert.equal(rewrite.status, 1);
  assert.match(rewrite.stderr, /car identity: refused: -c would step round the car identity's checks/);
  assert.equal(box.g(box.bare, 'for-each-ref'), '', 'nothing reached the remote');
});

test('#1463 the token file is checked, and never quoted', () => {
  const dir = tmp('rt-1463-token-');
  try {
    const f = path.join(dir, 't');
    write(f, `${TOKEN}\n`, 0o600);
    assert.equal(readToken(f), TOKEN);
    write(f, `${TOKEN}\n`, 0o644);
    assert.throws(() => readToken(f), (e) => /readable by others \(mode 644\)/.test(e.message) && !e.message.includes(TOKEN));
    write(f, `${TOKEN}\nsecond line\n`, 0o600);
    assert.throws(() => readToken(f), (e) => /does not hold one token/.test(e.message) && !e.message.includes(TOKEN));
    assert.throws(() => readToken(path.join(dir, 'none')), /cannot be read \(ENOENT\)/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.deepEqual(ghRepos(['pr', 'create', '-R', 'a/b', '--repo=c/d', '-Re/f', '--repo', 'g/h', '--', '--repo', 'i/j']), ['a/b', 'c/d', 'e/f', 'g/h']);
  assert.equal(repoOf('github.com/Example-Owner/Example-Repo'), REPO);
  assert.equal(repoOf(`https://x-access-token@github.com/${REPO}.git`), REPO);
  assert.equal(repoOf('/tmp/remote.git'), null);
});

test('#1587 C8 a remote URL carrying a password is refused before git connects', () => {
  localLevel(`RT_CAR_TOKEN_FILE=${box.tokenFile}\n`);
  const withPassword = `https://dev:${MAINTAINER}@github.com/${REPO}.git`;
  // Why: git takes a URL's own user and password and asks no helper, so the car's helper never answers.
  const filled = cli(['run', '--', 'git', 'credential', 'fill'], { input: `url=${withPassword}\n\n` });
  assert.match(filled.stdout, new RegExp(`^password=${MAINTAINER}$`, 'm'), "git keeps the URL's password: the car's helper is not asked");

  const feature = `refs/heads/x ${'a'.repeat(40)} refs/heads/feat/1-x ${'0'.repeat(40)}`;
  const hook = pushRefusals({ url: withPassword, lines: [feature], repo: REPO });
  assert.equal(hook.length, 1, 'the hook refuses it too');
  assert.match(hook[0], /carries a password/);
  assert.ok(!hook.join('\n').includes(MAINTAINER), 'never printed');

  box.g(box.work, 'config', 'remote.origin.pushurl', withPassword);
  box.g(box.work, 'config', `url.file://${box.bare}.insteadOf`, withPassword);
  try {
    for (const args of [['git', 'push', 'origin', 'feat/1-x'], ['node', '-e', '0']]) {
      const r = cli(['run', '--', ...args]);
      assert.equal(r.status, 1, `${args.join(' ')}: ${r.stderr}`);
      assert.match(r.stderr, /car identity: refused: remote\.origin\.pushurl carries a password/);
      assert.ok(!r.stderr.includes(MAINTAINER) && !r.stdout.includes(MAINTAINER), 'never printed');
    }
    const check = cli(['check']);
    assert.equal(check.status, 1);
    assert.match(check.stdout, /remote\.origin\.pushurl carries a password/);
    assert.ok(!check.stdout.includes(MAINTAINER));
    assert.equal(box.g(box.bare, 'for-each-ref'), '', 'nothing reached the remote');
  } finally {
    box.g(box.work, 'config', '--unset', 'remote.origin.pushurl');
    box.g(box.work, 'config', '--unset', `url.file://${box.bare}.insteadOf`, withPassword.replace(/[.]/g, '\\.'));
  }
  const direct = cli(['run', '--', 'git', 'ls-remote', `https://dev:${MAINTAINER}@127.0.0.1:9/x.git`]);
  assert.equal(direct.status, 1);
  assert.match(direct.stderr, /car identity: refused: an argument carries a password/);
  assert.ok(!direct.stderr.includes(MAINTAINER));

  const listing = (pairs) => pairs.map(([k, v]) => `${k}\n${v}`).join('\0') + '\0';
  const said = passwordUrls(
    listing([
      ['remote.origin.url', withPassword],
      ['remote.up.pushurl', `https://u:PASSWORD@github.com/${REPO}.git`],
      [`url.https://dev:${MAINTAINER}@github.com/.pushinsteadof`, 'https://github.com/'],
      [`url.https://dev:${MAINTAINER}@github.com/.insteadof`, 'https://github.com/'],
      ['http.https://github.com/.extraheader', `AUTHORIZATION: basic ${MAINTAINER}`],
      ['http.extraheader', `Authorization: token ${MAINTAINER}`],
    ]),
  );
  assert.equal(said.length, 6, said.join('\n'));
  assert.ok(!said.join('\n').includes(MAINTAINER), 'never printed');
  const OAUTH_BASIC = 'x-oauth-basic';
  const asUser = `https://${MAINTAINER}:${OAUTH_BASIC}@github.com/${REPO}.git`;
  const userLines = [...passwordUrls(listing([['remote.origin.url', asUser]])), ...pushRefusals({ url: asUser, lines: [feature], repo: REPO }), ...pushRefusals({ url: `https://${MAINTAINER}@example.invalid/x.git`, lines: [], repo: REPO })];
  assert.equal(userLines.length, 3, userLines.join('\n'));
  assert.ok(!userLines.join('\n').includes(MAINTAINER), userLines.join('\n'));
  assert.match(userLines[0], /https:\/\/<redacted>@github\.com\//);
  assert.deepEqual(
    passwordUrls(
      listing([
        ['remote.origin.url', `https://x-access-token@github.com/${REPO}.git`],
        ['url.https://github.com/.insteadof', 'git@github.com:'],
        ['http.extraheader', 'X-Trace: 1'],
        ['user.name', 'a:b@c'],
      ]),
    ),
    [],
  );
  const lane = laneEnv({ base: developerEnv(), identity: { file: box.tokenFile, repo: REPO }, token: TOKEN, home: '/nowhere' });
  const keys = Object.keys(lane).filter((k) => k.startsWith('GIT_CONFIG_KEY_')).map((k) => [lane[k], lane[k.replace('KEY', 'VALUE')]]);
  assert.ok(keys.some(([k, v]) => k === 'transfer.credentialsInUrl' && v === 'die'));
});

// protects: the check refuses a password in git's configuration or an argument, and a configuration it cannot read (#1173)
test('#1463 credentialLeaks, in process: a password in the configuration or an argument, and a configuration git cannot read', () => {
  const dir = tmp('rt-1173-');
  try {
    const repo = path.join(dir, 'repo');
    box.g(dir, 'init', '-q', repo);
    const env = { PATH: process.env.PATH, HOME: box.home };
    assert.deepEqual(credentialLeaks({ worktree: repo, env }), []);
    assert.deepEqual(credentialLeaks({ worktree: repo, env, command: ['git', 'push', 'origin', `https://github.com/${REPO}.git`] }), []);
    assert.deepEqual(credentialLeaks({ worktree: repo, env, command: ['git', 'ls-remote', `https://dev:${MAINTAINER}@127.0.0.1:9/x.git`] }), ["an argument carries a password, which git would use instead of the car's token"]);
    box.g(repo, 'remote', 'add', 'origin', `https://dev:${MAINTAINER}@github.com/${REPO}.git`);
    const said = credentialLeaks({ worktree: repo, env });
    assert.equal(said.length, 1, said.join('\n'));
    assert.match(said[0], /^remote\.origin\.url carries a password/);
    assert.ok(!said[0].includes(MAINTAINER), 'never printed');
    const unread = credentialLeaks({ worktree: path.join(dir, 'missing'), env });
    assert.equal(unread.length, 1);
    assert.match(unread[0], /could not be read \(.+\), so a URL with a password in it cannot be ruled out$/);
    const noGit = credentialLeaks({ worktree: repo, env: { PATH: path.join(dir, 'empty') } });
    assert.match(noGit[0], /could not be read \(.*ENOENT.*\)/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#1587 C9 gh api reads its endpoint after the options, whatever their values hold', () => {
  const refs = `repos/${REPO}/git/refs/heads/main`;
  for (const args of [
    ['api', '-H', 'Accept: application/vnd.github+json', refs, '-X', 'PATCH', '-f', 'sha=abc'],
    ['api', '--header', 'Accept: application/vnd.github+json', '-X', 'PATCH', refs],
    ['api', '--header=Accept: application/vnd.github+json', refs, '--method=PATCH'],
    ['api', '-HAccept: application/vnd.github+json', `repos/${REPO}/pulls/12/merge`, '-XPUT'],
    ['api', '--input', '/tmp/body.json', `repos/${REPO}/git/refs`],
    ['api', '--input=/tmp/body.json', `repos/${REPO}/git/refs`],
    ['api', '-q', '.object/sha', '-f', 'ref=refs/heads/x', `repos/${REPO}/git/refs`],
    ['api', '-f', 'ref=refs/heads/x', '-F', 'sha=a/b', `repos/${REPO}/git/refs`],
    ['api', '--jq', '.a/b', '-t', '{{.x}}/y', '-p', 'a/b', '--cache', '1h', '--hostname', 'github.com', refs, '-X', 'PATCH'],
    ['api', '-X', 'PATCH', '--', refs],
    ['api', `repos/${REPO}/git/refs?x=1`, '-f', 'ref=refs/heads/x'],
    ['api', '--paginate', '-i', '-X', 'POST', `/repos/${REPO}/merges`],
  ]) {
    assert.match(String(ghRefusal(args)), /a ref or a merge is not a car's to write/, args.join(' '));
  }
  // pflag reads `-X=DELETE` (bunched too) as `-X DELETE`.
  for (const args of [['api', '-X=DELETE', `repos/${REPO}/releases/1`], ['api', '-iX=DELETE', `repos/${REPO}/releases/1`], ['api', '-iXDELETE', `repos/${REPO}/releases/1`]]) {
    assert.equal(ghRefusal(args), 'gh api -X DELETE: a car deletes nothing', args.join(' '));
  }
  for (const args of [
    ['api', 'graphql', '-f', 'query=mutation { updateRef(input: {refId: "x", oid: "y", force: true}) { clientMutationId } }'],
    ['api', 'graphql', '-f', 'query=mutation M { mergePullRequest(input: {pullRequestId: "x"}) { clientMutationId } }'],
    ['api', '-H', 'Accept: application/vnd.github+json', 'graphql', '--raw-field=query=  mutation{deleteRef(input:{refId:"x"}){clientMutationId}}'],
    ['api', '/graphql', '-f', 'query=mutation { addComment(input: {subjectId: "x", body: "y"}) { clientMutationId } }'],
    ['api', 'graphql', '-F', 'query=@/tmp/q.graphql'],
    ['api', 'graphql', '-Fquery=@-'],
    ['api', 'graphql', '--input', '/tmp/body.json'],
  ]) {
    assert.match(String(ghRefusal(args)), /gh api graphql/, args.join(' '));
  }
  assert.equal(ghRefusal(['api', 'graphql', '-f', 'query=query { viewer { login } }']), null, 'a query passes');
  assert.equal(ghRefusal(['api', 'graphql', '-F', 'owner=@me', '-f', 'query=query($owner: String!) { user(login: $owner) { id } }']), null, 'a typed variable is not the query');
  for (const args of [
    ['api', '-H', 'Accept: application/vnd.github+json', refs],
    ['api', '-H', 'Accept: application/vnd.github+json', `repos/${REPO}/pulls/12/comments`, '-f', 'body=see a/b'],
    ['api', '--input', '/tmp/body.json', `repos/${REPO}/issues/1/comments`],
    ['api', '-q', '.ref', `repos/${REPO}/git/refs/heads/feat/1-x`],
  ]) {
    assert.equal(ghRefusal(args), null, args.join(' '));
  }
});

test("#1463 the conductor's start says the car identity only when it is on", () => {
  const base = { HOME: '/home/x', DISPATCH_CHECKOUT: '/repo/primary', DISPATCH_CLAUDE: '/home/x/.local/bin/claude' };
  const start = (env) => {
    const c = config({ ...base, ...env });
    return conductorCommand(c, 1463, '🟢', c.roles).at(-1);
  };
  const off = start({ RT_CAR_TOKEN_FILE: '' });
  const manual = { ...config(base), carIdentity: false };
  assert.equal(off, conductorCommand(manual, 1463, '🟢', manual.roles).at(-1));
  assert.doesNotMatch(off, /car identity/i);
  const on = start({ RT_CAR_TOKEN_FILE: `~/.config/${OLD_MACHINE_NAMES.dir}/car-token` });
  assert.ok(on.startsWith(off), 'the sentence is added at the end, nothing else moves');
  assert.match(on, / The car identity \(#1463\) is on, from RT_CAR_TOKEN_FILE, or .*node (?:rational-trains\/)?train\/car-identity\.mjs check .*node (?:rational-trains\/)?train\/car-identity\.mjs run -- <command>.*the release queue, every merge and every board write stay yours/);
  assert.doesNotMatch(on, /'/);
  assert.equal(start({ RT_CAR_TOKEN_FILE: `~/.config/${OLD_MACHINE_NAMES.dir}/car-token`, RT_PRODUCT_FACTS: 'off' }), off);
});
