// @ts-check
// What stays a person's where the factory has a GitHub App, and the update and the reviewers as the App (#2967). The stand-in gh
// keeps whose token each call had, and knows the person by a login of their own or by none.
import { NAMES_ENV } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { ownGitEnv } from '../../lib/code-host/own-git.mjs';
import { ghRun } from '../../lib/code-host/github/gh/run.mjs';
import { productPorts, valueOf } from '../../lib/code-host/hosts.mjs';
import { sourceCode } from '../../lib/code-host/source.mjs';
import { PUBLIC_SOURCE, systemRoot } from '../../lib/system-root.mjs';
import { starPill, starView } from '../../train/ops/core/star.mjs';
import { readStar } from '../../train/ops/node/star-source.mjs';
import { publishPublic } from '../../train/queue-artifacts.mjs';
import { main as rehearse, rehearsalIo } from '../../train/setup/rehearsal.mjs';
import { appMachine, ORIGIN } from './fixtures/app-machine.mjs';
import { githubApp } from './fixtures/github-app.mjs';
import { sourceAnswer } from './fixtures/gh-answers.mjs';
import { privateRemote } from './fixtures/private-remote.mjs';
import { forge, go, product, PRODUCT, QUEUED } from './fixtures/updated-product.mjs';

const TAG = 'v0.8.6';
const SIGNED_OUT = 'To get started with GitHub CLI, please run:  gh auth login';
const digestOf = (/** @type {string} */ token) => crypto.createHash('sha256').update(token).digest('hex');

/** This process's environment for the runners that take none. @param {import('node:test').TestContext} t @param {Record<string, string | undefined>} env */
function living(t, env) {
  const was = { ...process.env };
  const become = (/** @type {Record<string, string | undefined>} */ next) => {
    for (const name of Object.keys(process.env)) if (next[name] === undefined) delete process.env[name];
    for (const [name, value] of Object.entries(next)) if (value !== undefined) process.env[name] = value;
  };
  become(env);
  t.after(() => become(was));
}

/** gh on PATH, `login` whether the person has one. It answers what the public release, the star and the rehearsal ask. @param {Awaited<ReturnType<typeof githubApp>>} github @param {{ login?: boolean }} [o] */
function person(github, { login = true } = {}) {
  const [bin, log] = ['gh-bin', 'gh.jsonl'].map((name) => path.join(github.dir, name));
  for (const dir of [bin, github.env.HOME]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(bin, 'gh'), `#!${process.execPath}
const args = process.argv.slice(2), said = args.join(' ');
const token = process.env.GH_TOKEN;
require('node:fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify({ said, as: token ? require('node:crypto').createHash('sha256').update(token).digest('hex') : 'person' }) + '\\n');
const end = (code, text) => { (code ? process.stderr : process.stdout).write(text); process.exit(code); };
if (!token && !${login}) end(said === 'auth status' ? 1 : 4, ${JSON.stringify(`${SIGNED_OUT}\n`)});
if (said === 'auth status') end(0, 'signed in');
if (said === 'api user') end(0, JSON.stringify({ id: 7, login: 'Ada' }));
if (said.includes('/user/starred/')) end(1, 'gh: Not Found (HTTP 404)');
if (said.includes('matching-refs')) end(0, 'refs/tags/v0.8.5');
if (said.startsWith('repo list')) end(1, 'the list is down');
end(0, ${JSON.stringify(sourceAnswer('public'))});
`, { mode: 0o755 });
  const { GH_TOKEN: _, GITHUB_TOKEN: __, GH_REPO: ___, GH_HOST: ____, ...env } = { ...github.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
  let read = 0;
  return {
    env,
    /** Each call since the last look, as `<who>: <words>`. */
    calls: () => {
      const all = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
      const since = all.slice(read);
      read = all.length;
      return since.map(({ said, as }) => `${as === 'person' ? as : github.asks().some((r) => r.gave === as) ? 'app' : 'unknown'}: ${said}`);
    },
  };
}

/** The public release as the queue starts it, its tools stood in. */
function published() {
  /** @type {string[][]} */
  const ran = [];
  /** @type {string[]} */
  const lines = [];
  const sh = (/** @type {string} */ cmd, /** @type {string[]} */ args) => (ran.push([cmd, ...args]), cmd === 'git' ? `${'a'.repeat(40)}\trefs/tags/${TAG}` : '');
  const ok = publishPublic({ tag: TAG, sh, log: (l) => void lines.push(l), train: 5, from: '/factory.git', verified: true, owners: () => ['ada'] });
  return { ok, text: lines.join('\n'), authors: ran.filter((c) => c.includes('--author')).map((c) => c.at(-1)), steps: ran.filter((c) => c.includes('--add')).map((c) => String(c.at(-1))) };
}

// protects: a public release made or judged as the App, which is no owner, or a product's release that fails for want of a login (process)
test("[2967-14ddf5] the public release is the person's, checked against RT_OWNERS, and with no login it is a manual step", async (t) => {
  const github = await githubApp(t);
  const signed = person(github);
  living(t, signed.env);
  const made = published();
  assert.equal(made.ok, true, made.text);
  assert.deepEqual(made.authors, ['7+Ada@users.noreply.github.com']);
  const calls = signed.calls();
  assert.ok(calls.includes('person: api user'), calls.join('\n'));
  assert.deepEqual(calls.filter((c) => !c.startsWith('person: ')), []);

  const alone = person(github, { login: false });
  alone.calls();
  const left = published();
  assert.deepEqual([left.ok, left.authors], [false, []]);
  assert.equal(left.steps.length, 1);
  assert.match(left.steps[0], new RegExp(`^Publish ${TAG} on ${PUBLIC_SOURCE} .*node move/publish\\.mjs --tag .*gh auth login`));
  assert.deepEqual(alone.calls(), ['person: api user']);
});

// protects: the public source pushed to with the App's token, which GitHub refuses there (process)
test("[2967-14ddf5] git in the factory's environment signs in to the public source as the person", async (t) => {
  const m = await appMachine(t);
  const env = ownGitEnv({ env: m.env, cwd: m.checkout });
  m.run(m.checkout, 'git', ['ls-remote', `https://github.com/${PUBLIC_SOURCE}.git`], env);
  assert.deepEqual(m.who(), ['person fetch']);
});

// protects: a star asked of the App, which has none, or a pill that offers one nobody here can give (process)
test("[2967-12595d] a star is read and given with the person's login, and with none it is not offered", async (t) => {
  const github = await githubApp(t);
  const signed = person(github);
  living(t, signed.env);
  const host = sourceCode(PUBLIC_SOURCE);
  assert.equal(valueOf(host.starred()), false);
  valueOf(host.star());
  valueOf(productPorts().codeHost.star());
  const calls = signed.calls();
  assert.equal(calls.filter((c) => c.includes('user/starred/')).length, 3);
  assert.deepEqual(calls.filter((c) => !c.startsWith('person: ')), []);
  const pill = async () => starPill(starView({ star: { ...(await readStar({ gh: path.join(github.dir, 'gh-bin/gh') })), url: 'https://example.test' } }), false);
  assert.equal(await pill(), 'star');
  person(github, { login: false });
  assert.equal(await pill(), null);
});

// protects: a rehearsal that stops half way, its repositories made, or one whose tools take the App to repositories it is not on (process)
test("[2967-12595d] a rehearsal with no login refuses before its first call, and with one every call is the person's", async (t) => {
  const github = await githubApp(t);
  const alone = person(github, { login: false });
  living(t, alone.env);
  const scratch = path.join(github.dir, 'scratch');
  /** @type {string[]} */
  const said = [];
  const run = (/** @type {string[]} */ ...args) => rehearse([...args, '--scratch', scratch], { io: { ...rehearsalIo(), env: process.env, home: String(process.env.HOME), copy: () => null, say: (line) => void said.push(line) } });
  for (const args of [['--create', '--owner', 'ada'], ['--release-check'], ['--delete', '--owner', 'ada']]) {
    assert.equal(await run(...args), 2, said.join('\n'));
    assert.match(String(said.at(-1)), /refused, nothing done: a rehearsal .* gh auth login/);
    assert.deepEqual(alone.calls(), ['person: auth status'], 'who is signed in, and nothing else');
  }
  assert.equal(fs.existsSync(scratch), false);

  const signed = person(github);
  signed.calls();
  assert.equal(await run('--create', '--owner', 'ada'), 1);
  assert.deepEqual(signed.calls(), ['person: auth status', 'person: repo list ada --json name --limit 1000']);

  const names = path.join(String(process.env.HOME), '.config', 'rt-train');
  fs.mkdirSync(names, { recursive: true });
  fs.writeFileSync(path.join(names, 'notify.env'), `RT_GITHUB_APP_FILE=${github.file}\n`, { mode: 0o600 });
  const account = `const { factoryAccount, productHost } = await import(${JSON.stringify(path.join(systemRoot(), 'lib/code-host/hosts.mjs'))}); console.log(factoryAccount(productHost())?.login ?? 'the person');`;
  const asked = ['--input-type=module', '-e', account];
  const { RT_GITHUB_APP_FILE: _, ...bare } = process.env;
  assert.equal(execFileSync(process.execPath, asked, { env: bare, encoding: 'utf8' }), `${github.app.slug}[bot]\n`, 'the file alone names the App');
  for (const env of [process.env, bare]) {
    const started = rehearsalIo().run(process.execPath, asked, { env });
    assert.equal(started.stdout, 'the person\n', started.stderr);
  }
  fs.rmSync(names, { recursive: true });

  delete process.env.RT_GITHUB_APP_FILE;
  assert.equal(await run('--create', '--owner', 'ada'), 1);
  assert.deepEqual(signed.calls(), ['person: repo list ada --json name --limit 1000'], '[2967-618dea] with no App nothing more is asked');
});

// protects: a release rehearsal that the conductor starts, stopped as it fetches the release before from the factory's repository (process)
test("a rehearsal started in a session of the factory's reads the factory's own repository", async (t) => {
  const m = await appMachine(t);
  const env = ownGitEnv({ env: m.env, cwd: m.checkout });
  const r = rehearsalIo().run('git', ['-C', m.checkout, 'ls-remote', ORIGIN], { env });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(m.who(), ['app fetch']);
});

/**
 * One update of a product whose repository is private and behind the stand-in for github.com, with a person who has a login.
 * @param {import('node:test').TestContext} t @param {{ app: boolean }} o
 */
async function updated(t, { app }) {
  const [repoOwner, repoName] = PRODUCT.split('/');
  const github = await githubApp(t, { repos: [PRODUCT] });
  const remote = await privateRemote(t, { repo: PRODUCT });
  const p = product(['RT_AUTOPILOT=full', 'RT_AUTOPILOT_DECIDED=full 2026-12-01', QUEUED]);
  fs.mkdirSync(path.dirname(remote.bare), { recursive: true });
  fs.symlinkSync(p.origin, remote.bare);
  execFileSync('git', ['-C', p.repo, 'config', '--unset-all', `url.${p.origin}.insteadOf`]);
  fs.writeFileSync(path.join(p.home, '.gitconfig'), `${remote.config}[credential]\n\thelper = "!f() { echo username=person; echo password=theirs; }; f"\n`);
  const own = { ...github.env, ...NAMES_ENV, HOME: p.home, RT_REPO_OWNER: repoOwner, RT_REPO_NAME: repoName, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GH_TOKEN: 'the-persons-own', RT_GITHUB_APP_FILE: app ? github.file : undefined };
  living(t, own);
  const g = forge(p);
  /** @type {Set<string>} */
  const asked = new Set();
  const whose = (/** @type {NodeJS.ProcessEnv | undefined} */ env) => (github.asks().some((r) => r.gave === digestOf(String(env?.GH_TOKEN))) ? 'app' : 'person');
  const gh = (/** @type {string[]} */ args, /** @type {string} */ input, /** @type {object} */ opts) =>
    ghRun(args, { ...opts, input, run: /** @type {any} */ ((/** @type {string} */ _, /** @type {string[]} */ argv, /** @type {{ env?: NodeJS.ProcessEnv }} */ o) => {
      if (argv[0] === 'pr') asked.add(`${argv[1]}: ${whose(o.env ?? process.env)}`);
      return g.gh(argv);
    }) });
  const r = await go(p, g, { gh, env: { ...p.env, ...own } });
  const git = [...new Set(remote.signedIn().map((s) => `${s.does}: ${s.user === 'x-access-token' ? 'app' : s.user}`))].sort();
  return { r, g, asked: [...asked], git };
}

// protects: an update's pull request under the person's name, or one that a machine with no login cannot push (process)
test('[2967-f5102e] an update fetches, pushes, opens and merges its pull request as the App', async (t) => {
  const { r, g, asked, git } = await updated(t, { app: true });
  assert.equal(r.outcome.pr, 7, r.text);
  assert.equal(g.opened, 1);
  assert.deepEqual(git, ['fetch: app', 'push: app']);
  assert.ok(asked.includes('create: app'), asked.join('\n'));
  assert.deepEqual(asked.filter((a) => !a.endsWith(': app')), []);
});

// protects: an installation with no App whose update changes hands (process)
test("[2967-618dea] with no App an update is the person's, as it was", async (t) => {
  const { r, asked, git } = await updated(t, { app: false });
  assert.equal(r.outcome.pr, 7, r.text);
  assert.deepEqual(git, ['fetch: person', 'push: person']);
  assert.ok(asked.length > 0);
  assert.deepEqual(asked.filter((a) => !a.endsWith(': person')), []);
});

// protects: a review that cannot start on a machine with no login of a person's (process)
test("a reviewer's checkout is fetched as the App, and as the person where there is none", async (t) => {
  const m = await appMachine(t);
  const script = `const { fetchOrigin } = await import(${JSON.stringify(path.join(systemRoot(), 'cloud-reviewer/lib/pr-checkout.mjs'))}); fetchOrigin(process.cwd(), 'main');`;
  for (const [env, who] of /** @type {const} */ ([[m.env, 'app fetch'], [m.shell, 'person fetch']])) {
    const sha = m.advance();
    const r = m.run(m.checkout, process.execPath, ['--input-type=module', '-e', script], env);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(m.git(m.checkout, 'rev-parse', 'origin/main'), sha);
    assert.deepEqual(m.who(), [who]);
  }
});
