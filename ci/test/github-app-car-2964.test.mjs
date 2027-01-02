// @ts-check
// A file of its own (#2964): a car's identity with the factory's account behind it, each command started as it is, over a copy of the
// system in a product's checkout. cloud-reviewer/test/car-identity-1463.test.mjs is the same guard with a token a person wrote.
import { FAKE, NAMES_ENV, REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ENV_FILE } from '../../lib/settings.mjs';
import { carGit, readToken } from '../../train/car-identity.mjs';
import { conductorCommand, config } from '../../train/dispatch.mjs';
import { ORIGIN, appMachine } from './fixtures/app-machine.mjs';
import { privateRemote } from './fixtures/private-remote.mjs';
import { copySystem } from './fixtures/product.mjs';

const LEADER = fileURLToPath(new URL('fixtures/github-app.mjs', import.meta.url));
const CAR = { contents: 'write', pull_requests: 'write', issues: 'write', checks: 'read', actions: 'read' };
const BRANCH = 'feat/5-x';
const BASE = 'train/0.5.9';
const DUMP = ['node', '-e', 'process.stdout.write(JSON.stringify(process.env))'];
const NAMES = Object.entries({ ...NAMES_ENV, RT_GCP_PROJECT: 'none', RT_BOARD_NUMBER: 'none' }).map(([k, v]) => `${k}="${v}"\n`).join('');
const IGNORED = { '.gitignore': `${ENV_FILE}\nnode_modules/\n`, 'rational-trains.product.conf': 'RT_VERSION_FILE=VERSION\n', VERSION: '0.5.8\n' };

/** One text of a copy's file put in place of another, which must be there once. @param {string} file @param {[string, string][]} pairs */
function put(file, pairs) {
  let text = fs.readFileSync(file, 'utf8');
  for (const [from, to] of pairs) {
    assert.equal(text.split(from).length, 2, `${file}: ${from}`);
    text = text.replace(from, () => to);
  }
  fs.writeFileSync(file, text);
}

/** A `gh` that says who it ran as, or answers the plan of train #9 with the touches given for #5. @param {string} bin @param {string} plan */
function ghInto(bin, plan) {
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'gh'), `#!/usr/bin/env node
const asked = process.argv.slice(2).join(' ');
const body = require('node:fs').readFileSync(${JSON.stringify(plan)}, 'utf8');
const home = { nameWithOwner: ${JSON.stringify(REPO)} };
if (asked.includes('parent {')) process.stdout.write(JSON.stringify({ data: { repository: { issue: { repository: home, parent: { number: 9, repository: home } } } } }));
else if (asked.startsWith('issue view 9')) process.stdout.write(JSON.stringify({ body }));
else process.stdout.write(process.env.GH_TOKEN + ' ' + process.env.GH_REPO + ' ' + asked);
`, { mode: 0o755 });
}

/** The factory's App, a product on github.com, and a car's checkout of it on its branch. @param {import('node:test').TestContext} t @param {Parameters<typeof appMachine>[1]} [o] */
async function machine(t, o = {}) {
  const m = await appMachine(t, { ...o, lay: (checkout) => copySystem(path.join(checkout, 'rational-trains'), { tests: false }), files: IGNORED });
  // A car's environment is an allowlist, so the process that asks for a token is led to the stand-in by its own copy.
  put(path.join(m.checkout, 'rational-trains/lib/code-host/github/app/token.mjs'), [["import { mint } from './mint.mjs';\n", `import { mint } from './mint.mjs';\nprocess.env.STAND_IN_GITHUB_APP ??= ${JSON.stringify(m.env.STAND_IN_GITHUB_APP)};\nawait import(${JSON.stringify(LEADER)});\n`]]);
  m.git(m.checkout, 'commit', '-qam', 'led');
  m.git(m.checkout, 'push', '-q', m.remote.bare, 'main', `main:refs/heads/${BASE}`);
  for (const name of ['main', BASE]) m.git(m.checkout, 'update-ref', `refs/remotes/origin/${name}`, 'HEAD');
  m.git(m.checkout, 'switch', '-qc', BRANCH);
  fs.writeFileSync(path.join(m.checkout, ENV_FILE), NAMES);
  const [bin, plan] = [path.join(m.remote.dir, 'gh-bin'), path.join(m.remote.dir, 'plan.md')];
  const touches = (/** @type {string} */ cell) => fs.writeFileSync(plan, `| # | car | depends on | touches | developer effort | status |\n|---|---|---|---|---|---|\n| 1 | #5: a car | — | ${cell} | high | ⏳ |\n`);
  touches('`a.txt`');
  ghInto(bin, plan);
  const env = { ...m.env, PATH: `${bin}${path.delimiter}${m.env.PATH}` };
  const identity = (/** @type {string[]} */ ...args) => m.run(m.checkout, process.execPath, ['rational-trains/train/car-identity.mjs', ...args], env);
  const car = (/** @type {string[]} */ ...command) => identity('run', '--', ...command);
  const passed = (/** @type {string[]} */ ...command) => {
    const r = car(...command);
    assert.equal(r.status, 0, `${command.join(' ')}: ${r.stderr}`);
    return r;
  };
  /** What GitHub let each token do that git signed in with since the last look. */
  const rights = () => m.remote.signedIn().map((r) => m.github.given(r.password));
  return { ...m, env, touches, identity, car, passed, rights };
}

// protects: a car given all the App may do, another repository, or a workflow its plan does not name (process)
test("[2964-d4b64b] a car's token is for the one repository and a car's rights, and for workflows only where its plan names one", async (t) => {
  const m = await machine(t);
  const seen = JSON.parse(m.passed(...DUMP).stdout);
  assert.deepEqual(m.github.asks().map((r) => r.body), [{ repositories: [FAKE.repoName], permissions: CAR }]);
  assert.deepEqual([m.github.given(seen.GH_TOKEN), seen.GH_REPO], [CAR, REPO]);
  assert.deepEqual(Object.keys(seen).filter((name) => name.startsWith('RT_') || name === 'XDG_CACHE_HOME'), [], 'the environment is the allowlist');
  assert.match(m.identity('status').stdout, new RegExp(`^car identity: on, for ${REPO}, on github\\.com as example-trains\\[bot\\]`));
  const check = m.identity('check');
  assert.equal(check.status, 0, check.stdout);
  assert.ok(![check.stdout, check.stderr].join('').includes(seen.GH_TOKEN));
  assert.ok(m.passed('node', 'rational-trains/train/host.mjs', 'issue', 'view', '5').stdout.startsWith(`${seen.GH_TOKEN} ${REPO} `), "the one command runs as the car, not as the factory's App");

  m.commit(m.checkout, { [m.WORKFLOW]: 'on: pull_request\n' });
  const without = m.passed(...DUMP);
  assert.match(without.stderr, /car identity: #5 changes a workflow file or merges one in, and its touches in the plan of #9 name none: its token has no right to push one/);
  assert.deepEqual(m.github.given(JSON.parse(without.stdout).GH_TOKEN), CAR);
  m.touches('`a.txt`, `.github/workflows/ci.yml`');
  const below = m.run(path.join(m.checkout, '.github'), process.execPath, ['../rational-trains/train/car-identity.mjs', 'run', '--', 'git', 'push', '-q', 'origin', BRANCH], m.env);
  assert.equal(below.status, 0, below.stderr);
  assert.deepEqual(m.rights().at(-1), { ...CAR, workflows: 'write' }, 'from a folder below the top too');
  m.passed(...DUMP);
  assert.deepEqual(m.github.given(JSON.parse(m.passed(...DUMP).stdout).GH_TOKEN), CAR, 'one on the host already is not pushed again');

  m.git(m.checkout, 'switch', '-qc', 'feat/8-z', `origin/${BASE}`);
  m.commit(m.checkout, { [m.WORKFLOW]: 'on: [push, pull_request]\n' });
  m.git(m.checkout, 'push', '-q', m.remote.bare, `HEAD:refs/heads/${BASE}`);
  m.git(m.checkout, 'switch', '-q', BRANCH);
  m.passed('git', 'fetch', '-q', 'origin');
  m.git(m.checkout, 'merge', '-q', '--no-edit', '-X', 'theirs', `origin/${BASE}`);
  m.touches('`a.txt`');
  assert.match(m.passed(...DUMP).stderr, /merges one in, and its touches in the plan of #9 name none/);
  m.touches('`a.txt`, `.github/workflows/ci.yml`');
  m.passed('git', 'push', '-q', 'origin', BRANCH);
  assert.deepEqual(m.rights().at(-1), { ...CAR, workflows: 'write' }, "a merge brings another car's");
});

// protects: a lane that stops an hour after it began, or git given a token that ran out or that the host did not take (process)
test("[2964-f5de36] a token that ran out is replaced at the next command, and at the next ask of git's helper", async (t) => {
  const m = await machine(t, { world: { lifeMs: 240_000 } });
  const tokens = [1, 2].map(() => JSON.parse(m.passed(...DUMP).stdout).GH_TOKEN);
  assert.notEqual(tokens[0], tokens[1]);
  const before = m.github.asks().length;
  m.passed('sh', '-c', 'git fetch -q origin && git fetch -q origin');
  const used = new Set(m.remote.signedIn().map((r) => r.password));
  assert.deepEqual([used.size, m.github.asks().length - before], [2, 3], "one for the command, and one for each of git's asks");

  m.github.set({});
  m.passed('git', 'fetch', '-q', 'origin');
  const held = m.remote.signedIn().at(-1).password;
  m.remote.dead(held);
  assert.notEqual(m.car('git', 'fetch', '-q', 'origin').status, 0);
  m.passed('git', 'fetch', '-q', 'origin');
  assert.notEqual(m.remote.signedIn().at(-1).password, held, 'a token the host refused is given to nobody again');
});

// protects: the executor's driver pushing as the person or with all the App may do, and a token in reach of the model (process)
test("[2964-2feb06] the executor's driver fetches and pushes with the car's token, and its child has none", async (t) => {
  const m = await machine(t);
  m.git(m.checkout, 'switch', '-q', 'main');
  const at = (/** @type {string} */ name) => path.join(m.remote.dir, name);
  const hook = at('hook-ran');
  fs.writeFileSync(path.join(m.checkout, '.git/hooks/pre-push'), `#!/bin/sh\ntouch '${hook}'\n`, { mode: 0o755 });
  fs.writeFileSync(at('child.mjs'), `import fs from 'node:fs';
fs.writeFileSync(${JSON.stringify(at('child.json'))}, JSON.stringify(process.env));
fs.mkdirSync('rational-trains/changelog.d', { recursive: true });
fs.writeFileSync('rational-trains/changelog.d/6.md', '**Change:** feature\\n\\n- x\\n');
fs.writeFileSync(process.argv[3], JSON.stringify({ status: 'done', commit: 'feat: x', summary: 's', fixed: [], refused: [], block: null }));
`);
  fs.writeFileSync(at('drive.mjs'), `const { main } = await import(${JSON.stringify(path.join(m.checkout, 'rational-trains/train/lane-exec.mjs'))});
const steps = { install() {}, author() {}, doneIds: async () => 'held here', gh: () => '[]', stop: async () => '', rounds: () => [] };
process.exitCode = await main(['--car', '6', '--train', '9', '--base', 'origin/${BASE}', '--executor', 'command', '--command', ${JSON.stringify(at('child.mjs'))}, '--worktree', ${JSON.stringify(at('wt-6'))}, '--branch', 'feat/6-y', '--verifier-model', 'claude-x', '--turns', '1'],
  { repo: ${JSON.stringify(m.checkout)}, steps, issue: () => ({ title: 'Y', body: '', text: 'the issue', labels: ['rational-trains'] }), write: async () => ({ ok: true }), rates: {} });
`);
  const r = m.run(m.checkout, process.execPath, [at('drive.mjs')], { ...m.env, RT_TEST_WORKERS: '1' });
  assert.match(r.stdout, /"block":"not Ready in 1 turns"/, r.stderr);
  assert.deepEqual([...new Set(m.remote.signedIn().map((s) => s.does))], ['fetch', 'push']);
  assert.ok(m.rights().every((given) => JSON.stringify(given) === JSON.stringify(CAR)), JSON.stringify(m.rights()));
  const tokens = m.remote.signedIn().map((s) => s.password);
  assert.deepEqual(m.who(), ['app fetch', 'app push']);
  assert.match(m.git(m.remote.bare, 'log', '-1', '--format=%s', 'feat/6-y'), /^feat: x$/);
  assert.equal(fs.existsSync(hook), false, "the repository's hook is the executor's code");
  const child = fs.readFileSync(at('child.json'), 'utf8');
  assert.ok(tokens.every((token) => !child.includes(token)));
  assert.deepEqual(Object.keys(JSON.parse(child)).filter((name) => /TOKEN|^GIT_CONFIG|^GH_/.test(name)), []);
});

// protects: a refusal of the guard lost where the token is the App's, or a tool in the lane that takes the App's own rights (process)
test('[2964-3606ff] each refusal stands with a token the App gave, and what is a car\'s passes', async (t) => {
  const m = await machine(t);
  m.passed('git', 'push', '-q', 'origin', BRANCH);
  assert.deepEqual(m.rights().at(-1), CAR);
  const refs = m.git(m.remote.bare, 'for-each-ref');
  const merge = m.commit(m.checkout, { 'a.txt': '1\n' });
  m.git(m.checkout, 'tag', 'v9');
  m.git(m.checkout, 'branch', 'feat/5-rewritten', m.git(m.checkout, 'commit-tree', `${merge}^{tree}`, '-m', 'another history'));
  const OTHER = `${FAKE.repoOwner}/other`;
  const push = ['git', 'push', '-q', 'origin'];
  for (const [command, why] of /** @type {[string[], RegExp][]} */ ([
    [['gh', 'pr', 'merge', '7'], /gh pr merge: the merge is the conductor's/],
    [['gh', 'api', '-X', 'PATCH', `repos/${REPO}/git/refs/heads/main`, '-f', 'sha=x'], /a ref or a merge is not a car's to write/],
    [['gh', 'issue', 'view', '7', '-R', OTHER], /gh names/],
    [['node', 'rational-trains/train/host.mjs', 'pr', 'merge', '7'], /host\.mjs pr merge: the merge is the conductor's/],
    [['node', 'rational-trains/train/host.mjs', 'issue', 'view', '7', '-R', OTHER], /host\.mjs names/],
    [['git', 'ls-remote', `https://github.com/${OTHER}.git`], /the one repository this car's identity serves/],
    [[...push, 'HEAD:main'], /refs\/heads\/main: main is the release's/],
    [[...push, `HEAD:${BASE}`], /a train branch the queue's/],
    [[...push, 'v9'], /never a tag or another ref/],
    [[...push, `:${BRANCH}`], /a car deletes no branch/],
    [[...push, '--force', `feat/5-rewritten:${BRANCH}`], /a force-push would replace commits/],
    [[...push, '--no-verify', BRANCH], /would step round/],
  ])) {
    const r = m.car(...command);
    assert.notEqual(r.status, 0, command.join(' '));
    assert.match(r.stderr, why, command.join(' '));
  }
  assert.equal(m.git(m.remote.bare, 'for-each-ref'), refs);

  m.passed('env', `RT_PRODUCT_ROOT=${m.home}`, ...push, BRANCH);
  m.remote.forget();
  fs.appendFileSync(path.join(m.checkout, ENV_FILE), `RT_GITHUB_APP_FILE="${m.github.file}"\n`);
  m.passed('node', 'rational-trains/lib/code-host/own-git.mjs', ...push, BRANCH);
  assert.deepEqual(m.rights().at(-1), CAR, "a tool that takes the factory's own git keeps the car's");
  for (const url of [`git@github.com:${REPO}.git`, `github-work:${REPO}.git`]) {
    m.git(m.checkout, 'remote', 'set-url', 'origin', url);
    m.passed('git', 'fetch', '-q', 'origin');
  }
  assert.deepEqual(m.who(), ['app fetch', 'app push']);
  m.git(m.checkout, 'remote', 'set-url', 'origin', ORIGIN.replace('https://', `https://someone:${'PASSWORD'}@`));
  assert.match(m.car('git', 'fetch', '-q', 'origin').stderr, /refused: remote\.origin\.url carries a password/);

  const file = path.join(m.remote.dir, 'car-token');
  const token = 'aB3.-_xY9'.repeat(40).slice(0, 300);
  fs.writeFileSync(file, `${token}\n`, { mode: 0o600 });
  assert.equal(readToken(file), token);
  m.git(m.checkout, 'remote', 'set-url', 'origin', ORIGIN);
  fs.appendFileSync(path.join(m.checkout, ENV_FILE), `RT_CAR_TOKEN_FILE="${file}"\n`);
  assert.equal(JSON.parse(m.passed(...DUMP).stdout).GH_TOKEN, token, 'a token a person wrote wins');
});

// protects: the person's login taken where the App gives no token (process)
test('[2964-3606ff] with no token a command does not run, and nobody else signs in', async (t) => {
  const m = await machine(t, { world: { permissions: { metadata: 'read', contents: 'write' } } });
  const r = m.car(...DUMP);
  assert.deepEqual([r.status, r.stdout], [1, '']);
  assert.match(r.stderr, /^car identity: the GitHub App example-trains was not given /);
  const asked = spawnSync(process.execPath, [path.join(m.checkout, 'rational-trains/train/car-identity.mjs'), 'credential', '--repo', REPO, '--host', 'github.com', '--rights', JSON.stringify({ prs: 'write' }), '--found', JSON.stringify({ RT_GITHUB_APP_FILE: m.github.file }), 'get'], { cwd: m.checkout, encoding: 'utf8', env: m.shell, input: `protocol=https\nhost=github.com\npath=${REPO}.git\n` });
  assert.equal(asked.stdout, 'quit=1\n');
  assert.match(asked.stderr, /^car identity: the GitHub App/);
});

const FORGE = 'code.example';
/** A code host of this test's own: its address, its command `ce`, and an account whose one token does all the account may. */
const FORGE_WEB = `import { github } from '../github/web.mjs';
export const forge = Object.freeze({ ...github, host: '${FORGE}', origin: 'https://${FORGE}/', ssh: ['git@${FORGE}:'], needs: { ...github.needs, name: 'Code Example', tools: ['ce'] } });
`;
const FORGE_ADAPTER = `import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { githubAdapter } from '../github/adapter.mjs';
import { hostRefusal } from '../github/car.mjs';
import { forge } from './web.mjs';
const own = ({ env = process.env } = {}) => (env.CE_ACCOUNT ? { login: 'trains', token: () => ({ token: fs.readFileSync(env.CE_ACCOUNT, 'utf8').trim(), expiresAt: null, narrowed: false }), refused() {}, found: { CE_ACCOUNT: env.CE_ACCOUNT } } : null);
const car = {
  user: 'ce-user', secrets: ['CE_TOKEN'], env: ({ repo, token }) => ({ CE_TOKEN: token, CE_REPO: repo }),
  refusal: ([verb]) => (verb === 'land' ? 'ce land: the merge is the conductor\\'s' : null),
  hostRefusal: (args, repo) => hostRefusal(args, repo, forge.host),
};
export const forgeAdapter = Object.freeze({ ...githubAdapter, ...forge, own, car, runner: (args, input, { env }) => execFileSync('ce', args, { encoding: 'utf8', input, env }).trim() });
`;

/** The same checkout on that host: three lists of the copy's name it, as a release that knew it would. @param {import('node:test').TestContext} t */
async function forgeMachine(t) {
  const remote = await privateRemote(t, { repo: REPO, host: FORGE });
  const [home, bin, checkout, account] = ['home', 'bin', 'checkout', 'account'].map((name) => path.join(remote.dir, name));
  const system = path.join(checkout, 'rational-trains');
  for (const dir of [home, bin]) fs.mkdirSync(dir);
  copySystem(system, { tests: false });
  const host = path.join(system, 'lib/code-host');
  fs.mkdirSync(path.join(host, 'forge'));
  fs.writeFileSync(path.join(host, 'forge/web.mjs'), FORGE_WEB);
  fs.writeFileSync(path.join(host, 'forge/adapter.mjs'), FORGE_ADAPTER);
  put(path.join(system, 'lib/settings.mjs'), [["(['github']));", "(['github', 'forge']));"]]);
  put(path.join(host, 'remotes.mjs'), [["import { github } from './github/web.mjs';", "import { github } from './github/web.mjs';\nimport { forge } from './forge/web.mjs';"], ['HOSTS = Object.freeze({ github });', 'HOSTS = Object.freeze({ github, forge });']]);
  put(path.join(host, 'hosts.mjs'), [["import { githubAdapter } from './github/adapter.mjs';", "import { githubAdapter } from './github/adapter.mjs';\nimport { forgeAdapter } from './forge/adapter.mjs';"], ['Object.freeze({ github: githubAdapter })', 'Object.freeze({ github: githubAdapter, forge: forgeAdapter })']]);
  fs.writeFileSync(path.join(bin, 'ce'), '#!/bin/sh\necho "$CE_TOKEN $CE_REPO $*"\n', { mode: 0o755 });
  const token = 'the.account-token';
  fs.writeFileSync(account, `${token}\n`, { mode: 0o600 });
  const asked = path.join(remote.dir, 'person-asked');
  fs.writeFileSync(path.join(home, '.gitconfig'), `${remote.config}[user]\n\tname = A Person\n\temail = person@example.invalid\n[credential]\n\thelper = "!f() { echo x >> '${asked}'; echo username=person; echo password=theirs; }; f"\n`);
  fs.writeFileSync(path.join(home, '.netrc'), `machine ${FORGE} login person password theirs\n`, { mode: 0o600 });
  for (const [name, text] of Object.entries(IGNORED)) fs.writeFileSync(path.join(checkout, name), text);
  fs.writeFileSync(path.join(checkout, ENV_FILE), `${NAMES}RT_CODE_HOST="forge"\n`);
  const env = { PATH: `${bin}${path.delimiter}${process.env.PATH}`, HOME: home, TMPDIR: remote.dir, LANG: 'C', CE_ACCOUNT: account, GIT_CONFIG_NOSYSTEM: '1' };
  const run = (/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {string | undefined} */ input) => spawnSync(cmd, args, { cwd: checkout, env, encoding: 'utf8', input, timeout: 120_000 });
  const git = (/** @type {string[]} */ ...args) => {
    const r = run('git', args, undefined);
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-q', '-m', 'main');
  fs.mkdirSync(path.dirname(remote.bare), { recursive: true });
  git('clone', '-q', '--bare', checkout, remote.bare);
  git('remote', 'add', 'origin', `https://${FORGE}/${REPO}.git`);
  git('switch', '-qc', BRANCH);
  const identity = (/** @type {string[]} */ args, /** @type {string} */ input = '') => run(process.execPath, ['rational-trains/train/car-identity.mjs', ...args], input);
  return { remote, token, asked, git, identity, car: (/** @type {string[]} */ command, /** @type {string} */ input = '') => identity(['run', '--', ...command], input) };
}

// protects: [2964-b69dc5] a car's identity that holds on GitHub alone, its token and its refusals lost on another host (process)
test("[2964-59bd1b] on another host a car works under the factory's account, which the record says, and every refusal stands", async (t) => {
  const m = await forgeMachine(t);
  const WIDE = /car identity: code\.example cannot hold a token to one repository and a car's rights: this car runs under trains with all that account may do/;
  for (const verb of ['status', 'check']) {
    const r = m.identity([verb]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, WIDE, verb);
    assert.ok(!r.stdout.includes(m.token));
  }
  for (const [command, out] of /** @type {[string[], string][]} */ ([
    [['git', 'fetch', '-q', 'origin'], ''],
    [['git', 'push', '-q', 'origin', BRANCH], ''],
    [['ce', 'issue', 'view', '5'], `${m.token} ${REPO} issue view 5\n`],
    [['node', 'rational-trains/train/host.mjs', 'issue', 'view', '5'], `${m.token} ${REPO} issue view 5\n`],
    [['node', 'rational-trains/train/host.mjs', 'api', `repos/${REPO}/issues/5`], `${m.token} ${REPO} api repos/${REPO}/issues/5\n`],
  ])) {
    const r = m.car(command);
    assert.deepEqual([r.status, r.stdout], [0, out], `${command.join(' ')}: ${r.stderr}`);
    assert.match(r.stderr, WIDE);
  }
  const signed = m.remote.signedIn();
  assert.deepEqual([...new Set(signed.map((s) => `${s.user} ${s.password} ${s.does}`))], [`ce-user ${m.token} fetch`, `ce-user ${m.token} push`]);
  assert.match(m.git('ls-remote', m.remote.bare, BRANCH), /feat\/5-x$/);

  const refs = m.git('ls-remote', m.remote.bare);
  m.git('commit', '-q', '--allow-empty', '-m', 'more');
  m.git('tag', 'v9');
  m.git('branch', 'feat/5-rewritten', m.git('commit-tree', 'HEAD^{tree}', '-m', 'another history'));
  const push = ['git', 'push', '-q', 'origin'];
  const host = ['node', 'rational-trains/train/host.mjs'];
  for (const [command, why] of /** @type {[string[], RegExp][]} */ ([
    [['gh', 'issue', 'view', '5'], /gh is GitHub's own command, and this car's identity serves example-owner\/example-repo on code\.example alone/],
    [[...host, 'issue', 'view', '5', '-R', `github.com/${REPO}`], /host\.mjs names "github\.com\//],
    [[...host, 'issue', 'view', '5', '-R', 'a/b'], /host\.mjs names "a\/b"/],
    [[...host, 'pr', 'merge', '5'], /the merge is the conductor's/],
    [['ce', 'land', '5'], /ce land: the merge is the conductor's/],
    [['git', 'ls-remote', `https://${FORGE}/a/b.git`], /refused: https:\/\/code\.example\/a\/b\.git is not https:\/\/code\.example\/example-owner\/example-repo/],
    [['git', 'ls-remote', `ssh://git@github.com/${REPO}.git`], /SSH is refused/],
    [[...push, 'HEAD:main'], /main is the release's/],
    [[...push, 'HEAD:train/0.5.9'], /a train branch the queue's/],
    [[...push, 'v9'], /never a tag/],
    [[...push, `:${BRANCH}`], /deletes no branch/],
    [[...push, '--force', `feat/5-rewritten:${BRANCH}`], /a force-push would replace/],
  ])) {
    const r = m.car(command);
    assert.notEqual(r.status, 0, command.join(' '));
    assert.match(r.stderr, why, command.join(' '));
  }
  const elsewhere = m.car(['git', 'credential', 'fill'], `protocol=https\nhost=github.com\npath=${REPO}.git\n\n`);
  assert.match(elsewhere.stderr, /refused: https:\/\/github\.com\/.* is not https:\/\/code\.example\//);
  assert.ok(!elsewhere.stdout.includes(m.token));
  assert.equal(m.git('ls-remote', m.remote.bare), refs, 'nothing of it reached the repository');
  assert.equal(fs.existsSync(m.asked), false, "the person's helper was never asked");
});

// protects: a lane changed by this release where the factory has no account of its own (process)
test('[2964-99ad8b] with no App set a command, the driver and the conductor are as they were', async (t) => {
  const m = await appMachine(t);
  const run = (/** @type {string[]} */ ...args) => m.run(m.checkout, process.execPath, [path.resolve(path.dirname(LEADER), '../../../train/car-identity.mjs'), ...args], m.shell);
  const r = run('run', '--', ...DUMP);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual([JSON.parse(r.stdout), r.stderr], [JSON.parse(JSON.stringify(m.shell)), '']);
  assert.match(run('status').stdout, /^car identity: off /);
  assert.equal(await carGit({ dir: m.checkout, env: { ...m.shell, RT_CAR_TOKEN_FILE: '/never/read' } }), null);
  const start = (/** @type {Record<string, string | undefined>} */ env) => {
    const c = config({ HOME: m.home, DISPATCH_CHECKOUT: m.checkout, DISPATCH_CLAUDE: '/bin/true', ...NAMES_ENV, ...env });
    return String(conductorCommand(c, 9, '🟢', c.roles).at(-1));
  };
  const off = start({});
  assert.doesNotMatch(off, /car identity/i);
  const on = start({ RT_GITHUB_APP_FILE: m.github.file });
  assert.ok(on.startsWith(off) && / The car identity \(#1463\) is on/.test(on));
});
