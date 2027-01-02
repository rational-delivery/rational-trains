// @ts-check
// Beside github-app-git-2961.test.mjs (#2961): each of the factory's own processes started as it is, over a copy of the system in
// a product's checkout, which is the slow half.
import { NAMES_ENV, REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { RECORD } from '../../lib/session-hook.mjs';
import { COPIED, copyDir, entryCommand } from '../../lib/session-hook-install.mjs';
import { conductorCommand, config, runTick } from '../../train/dispatch.mjs';
import { appMachine } from './fixtures/app-machine.mjs';
import { copySystem } from './fixtures/product.mjs';
import { stubsInto } from './fixtures/stubs.mjs';

const TRAIN = 'train/0.5.9';
const PRODUCT = { '.gitignore': 'rational-trains.env\nnode_modules/\n', 'rational-trains.product.conf': 'RT_VERSION_FILE=VERSION\n', VERSION: '0.5.8\n' };
const LOCKED = 9752;

/** A product with the system in it, and a `gh` that answers what `says` has for its words. @param {import('node:test').TestContext} t @param {Parameters<typeof appMachine>[1]} [o] */
async function product(t, o = {}) {
  const m = await appMachine(t, { ...o, lay: (checkout) => copySystem(path.join(checkout, 'rational-trains'), { tests: false }), files: PRODUCT });
  const bin = stubsInto(path.join(m.home, '.local', 'bin'));
  const answers = path.join(m.remote.dir, 'gh-says.json');
  const says = (/** @type {[string, unknown][]} */ table) => fs.writeFileSync(answers, JSON.stringify(table.map(([words, out]) => [words, typeof out === 'string' ? out : JSON.stringify(out)])));
  says([]);
  fs.writeFileSync(path.join(bin, 'gh'), `#!/usr/bin/env node
const asked = process.argv.slice(2).join(' ');
const hit = JSON.parse(require('node:fs').readFileSync(${JSON.stringify(answers)}, 'utf8')).find(([words]) => asked.startsWith(words));
if (!hit) process.exitCode = console.error('gh: no such answer') ?? 1; else process.stdout.write(hit[1]);
`, { mode: 0o755 });
  const own = { ...m.env, PATH: `${bin}${path.delimiter}${m.env.PATH}`, RT_GCP_PROJECT: 'none', RT_BOARD_NUMBER: 'none' };
  const at = (/** @type {string} */ name, root = m.checkout) => path.join(root, 'rational-trains', name);
  const node = (/** @type {string} */ name, /** @type {string[]} */ args, /** @type {Record<string, string | undefined>} */ more = {}, cwd = m.checkout) => m.run(cwd, process.execPath, [at(name, cwd), ...args], { ...own, ...more });
  const branch = (/** @type {string} */ name) => {
    m.git(m.checkout, 'switch', '-qc', name);
    m.git(m.checkout, 'push', '-q', m.remote.bare, name);
    m.git(m.checkout, 'update-ref', `refs/remotes/origin/${name}`, 'HEAD');
  };
  return { ...m, says, own, at, node, branch };
}

// protects: one of the factory's processes left on the person's login, which a machine with none stops at (process)
test("[2961-37ea29] each of the factory's processes fetches and pushes as the App, and the person's helper is never asked", async (t) => {
  const m = await product(t);

  const list = m.node('train/todo-list.mjs', ['--init'], { RT_TODO_LIST: 'git origin rt/todo TODO.md' });
  assert.equal(list.status, 0, list.stderr);
  assert.deepEqual(m.who(), ['app fetch', 'app push'], 'the to-do list');

  const dispatcher = path.join(m.remote.dir, 'rt-dispatcher');
  m.git(m.checkout, 'worktree', 'add', '-q', '--detach', dispatcher, 'origin/main');
  const state = path.join(m.home, '.rational-trains');
  /** A release the dispatcher's worktree has already, so its activation ends at the fetch. */
  const current = (/** @type {string} */ text) => {
    const sha = m.advance({ 'a.txt': text });
    m.git(dispatcher, 'fetch', '-q', m.remote.bare, 'main');
    m.git(dispatcher, 'checkout', '-q', '--detach', sha);
    fs.mkdirSync(state, { recursive: true });
    fs.writeFileSync(path.join(state, RECORD), JSON.stringify({ sha }));
    return sha;
  };
  const fetched = current('1\n');
  const ticked = m.run(dispatcher, 'bash', [m.at('train/dispatch.sh', dispatcher), '--tick'], m.own);
  assert.match(ticked.stdout, /signal unreadable/, `${ticked.stdout}${ticked.stderr}`);
  assert.equal(m.git(dispatcher, 'rev-parse', 'origin/main'), fetched);
  assert.deepEqual(m.who(), ['app fetch'], "the dispatcher's tick");
  const next = current('2\n');
  m.run(dispatcher, process.execPath, [m.at('train/activate.mjs', dispatcher), '--check'], m.own);
  assert.equal(m.git(dispatcher, 'rev-parse', 'origin/main'), next);
  assert.deepEqual(m.who(), ['app fetch'], 'the activation alone');

  m.branch(TRAIN);
  assert.match(m.node('train/train-release.mjs', ['--train', '5', '--dry-run']).stderr, /^train-release: /);
  assert.deepEqual(m.who(), ['app fetch'], "the train's release");

  m.branch('fix/7-x');
  m.commit(m.checkout, { 'b.txt': '1\n' });
  m.says([['pr view 9', { headRefOid: m.git(m.checkout, 'rev-parse', 'HEAD'), headRefName: 'fix/7-x', title: 'fix: x (#7)' }]]);
  assert.match(m.node('train/release-queue.mjs', ['--pr', '9', '--target', TRAIN, '--train', '5', '--dry-run']).stderr, /release stopped at no review is recorded/);
  assert.deepEqual(m.who(), ['app fetch'], 'the queue');
  m.commit(m.checkout, { [m.WORKFLOW]: 'on: pull_request\n' });
  m.says([['pr view 9', 'fix/7-x']]);
  const publish = `const [{ liveSh }, { publishHead }, { takeOwnGit }] = await Promise.all(['train/release-queue.mjs', 'train/queue-ci.mjs', 'lib/code-host/own-git.mjs'].map((f) => import(${JSON.stringify(path.join(m.checkout, 'rational-trains/'))} + f)));
takeOwnGit(); publishHead({ sh: liveSh(), pr: 9, head: 'x', run: {} });`;
  const published = m.run(m.checkout, process.execPath, ['--input-type=module', '-e', publish], m.own);
  assert.equal(published.status, 0, published.stderr);
  const [{ password }] = m.remote.signedIn();
  assert.deepEqual(m.github.given(password), { contents: 'write', workflows: 'write' });
  assert.deepEqual(m.who(), ['app push'], "the queue's push of its candidate");

  m.git(m.checkout, 'switch', '-q', TRAIN);
  m.branch(`fix/${LOCKED}-sum`);
  const author = path.join(m.remote.dir, 'author.mjs');
  fs.writeFileSync(author, "import fs from 'node:fs';\nfs.mkdirSync('test', { recursive: true });\nfs.writeFileSync('test/sum.test.mjs', \"import { test } from 'node:test';\\ntest('sum', () => { throw new Error('off by one'); });\\n\");\nfs.writeFileSync(process.argv[2], JSON.stringify({ answer: 'locked', why: 'it fails' }));\n");
  m.says([[`issue view ${LOCKED}`, { title: 'The sum', body: '**Bug fix:** yes\n\nOff by one.', labels: [], number: LOCKED, comments: [], author: { login: 'o' } }], ['api --paginate', '']]);
  const locked = m.node('train/locked-tests.mjs', ['write', '--car', String(LOCKED), '--train', '5', '--base', `origin/${TRAIN}`, '--command', author], { RT_TEST_ONE: 'node-tap node --test --test-reporter=tap --test-reporter-destination={report} {file}', RT_TEST_AUTHORS: 'codex' });
  assert.equal(JSON.parse(locked.stdout || '{}').pushed, true, `${locked.stdout}${locked.stderr}`);
  assert.deepEqual(m.who(), ['app push'], 'the locked test');
});

// protects: a conductor whose tmux server was up before the App was set, with no environment of its own (process)
test('[2961-37ea29] the conductor is started with the environment in its own line, and no token in it', async (t) => {
  const m = await appMachine(t);
  const session = path.join(m.remote.dir, 'session');
  fs.writeFileSync(session, '#!/bin/sh\ngit fetch -q origin && git push -q origin HEAD:refs/heads/feat/3-z && git config --get-all http.https://other.invalid/.extraHeader\n', { mode: 0o755 });
  const theirs = 'http.https://other.invalid/.extraHeader';
  const held = (/** @type {Record<string, string | undefined>} */ env) => ({ ...env, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: theirs, GIT_CONFIG_VALUE_0: 'Authorization: theirs=1' });
  const lineOf = (/** @type {Record<string, string | undefined>} */ env) => {
    const c = config({ ...env, DISPATCH_CHECKOUT: m.checkout, DISPATCH_CLAUDE: session });
    return conductorCommand(c, 5, '🟢', c.roles);
  };
  const line = lineOf(held(m.env));
  assert.ok(!line.join(' ').includes('theirs=1'), "nor another host's secret");
  const at = line.indexOf('bash');
  const r = m.run(m.checkout, line[at], line.slice(at + 1), held(m.shell));
  assert.deepEqual([r.status, r.stdout], [0, 'Authorization: theirs=1\n'], r.stderr);
  for (const { password } of m.remote.signedIn()) assert.ok(!line.join(' ').includes(password));
  assert.deepEqual(m.who(), ['app fetch', 'app push']);
  /** @type {Record<string, string | undefined>} */
  const ticks = { ...m.env };
  const c = config({ ...m.env, DISPATCH_CHECKOUT: m.checkout });
  runTick({ c, env: ticks, run: () => assert.fail('nothing runs before it') });
  assert.equal(m.run(m.checkout, 'git', ['fetch', '-q', 'origin'], ticks).status, 0);
  assert.deepEqual(m.who(), ['app fetch'], 'what a tick starts');
  assert.ok(!lineOf(m.shell).some((word) => word.includes('GIT_CONFIG_') || word.startsWith('git-config=')), 'with no App the line is as it was');
});

// protects: the proof train refused on a machine with no login, by a run that read its settings before the App was there (process)
test('[2961-e0eb34] the setup fetches as the App in the run that connected it, and so does the proof filer alone', async (t) => {
  const m = await product(t, { login: false });
  m.says([['issue list', []], ['api user', { id: 1, login: 'o' }], [`api --paginate repos/${REPO}/milestones`, { title: 'Phase 1', dueOn: '2027-02-01T00:00:00Z' }]]);
  const { RT_GITHUB_APP_FILE: file, ...bare } = m.own;
  const out = path.join(m.remote.dir, 'filed.json');
  const filer = [m.at('train/setup/steps/95-proof.mjs'), '--file', '--out', out];
  const script = `import fs from 'node:fs';
const { wizardIo } = await import(${JSON.stringify(m.at('train/setup/wizard.mjs'))});
const io = wizardIo({ root: process.cwd() });
const fetch = () => io.run('git', ['-C', process.cwd(), 'fetch', '-q', 'origin', 'main']).status;
const before = fetch();
fs.writeFileSync('rational-trains.env', ${JSON.stringify(`RT_GITHUB_APP_FILE=${file}\n`)}, { mode: 0o600 });
const after = fetch();
io.run('git', ['-C', process.cwd(), 'update-ref', '-d', 'refs/remotes/origin/main']);
io.run(process.execPath, ${JSON.stringify(filer)});
console.log(JSON.stringify([before, after, fs.existsSync(${JSON.stringify(out)})]));`;
  const list = { RT_TODO_LIST: 'git origin rt/todo TODO.md' };
  const readList = `const { step } = await import(${JSON.stringify(m.at('train/setup/steps/30-deployment.mjs'))});
const { wizardIo } = await import(${JSON.stringify(m.at('train/setup/wizard.mjs'))});
console.log(step.after({}, wizardIo({ root: process.cwd() })).lines[0].text);`;
  const listed = () => m.run(m.checkout, process.execPath, ['--input-type=module', '-e', readList], { ...m.own, ...list });
  assert.match(listed().stdout, /holds no list \(missing\)/, "read in the setup's own process");
  assert.equal(m.node('train/todo-list.mjs', ['--init'], list).status, 0);
  assert.match(listed().stdout, /holds it now/);
  assert.deepEqual(m.who(), ['app fetch', 'app push']);
  const first = m.advance();
  const run = m.run(m.checkout, process.execPath, ['--input-type=module', '-e', script], bare);
  assert.deepEqual(JSON.parse(run.stdout), [128, 0, true], run.stderr);
  assert.equal(m.git(m.checkout, 'rev-parse', 'origin/main'), first, 'fetched again by the filer');
  assert.deepEqual(m.who(), ['app fetch']);
  const second = m.advance();
  m.run(m.checkout, process.execPath, filer, bare);
  assert.equal(m.git(m.checkout, 'rev-parse', 'origin/main'), second, fs.readFileSync(out, 'utf8'));
  assert.deepEqual(m.who(), ['app fetch']);

  m.git(m.checkout, 'config', 'http.extraHeader', 'Authorization: Basic dGhlaXJz');
  m.run(m.checkout, process.execPath, filer, bare);
  assert.match(JSON.parse(fs.readFileSync(out, 'utf8')).error, /^git does not go out as the factory's account: http\.extraheader sends/);
  assert.deepEqual(m.who(), []);
});

// protects: the session hook or the night, which no conductor starts, stopped at a private repository on a machine with no login (process)
test("[2961-48e729] the installed session hook and the nightly launcher, each alone, fetch as the App that the local settings name", async (t) => {
  const m = await product(t, { login: false });
  const put = (/** @type {Record<string, string>} */ lines) => fs.writeFileSync(path.join(m.checkout, 'rational-trains.env'), Object.entries(lines).map(([k, v]) => `${k}=${v}\n`).join(''), { mode: 0o600 });
  const local = { RT_PRIMARY_FOLLOWS_MAIN: 'yes', RT_REPO_OWNER: NAMES_ENV.RT_REPO_OWNER, RT_REPO_NAME: NAMES_ENV.RT_REPO_NAME, RT_GCP_PROJECT: 'none' };
  /** As Claude Code and cron start one: nothing of the factory's in its environment; the last two lead the App to its stand-in. */
  const bare = Object.fromEntries(['HOME', 'XDG_CACHE_HOME', 'GIT_CONFIG_NOSYSTEM', 'GIT_TERMINAL_PROMPT', 'NODE_OPTIONS', 'STAND_IN_GITHUB_APP'].map((k) => [k, m.env[k]]));
  const env = { ...bare, PATH: m.own.PATH };
  const copy = copyDir(m.home);
  for (const file of COPIED) {
    fs.mkdirSync(path.dirname(path.join(copy, file)), { recursive: true });
    fs.copyFileSync(m.at(file), path.join(copy, file));
  }
  const hook = () => {
    const r = m.run(m.checkout, 'sh', ['-c', entryCommand(copy).replace(/ \|\| true .*$/, '')], { ...env, CLAUDE_PROJECT_DIR: m.checkout });
    assert.deepEqual([r.status, r.stderr], [0, '']);
    return JSON.parse(r.stdout).systemMessage;
  };
  const night = () => m.node('lib/test-executor/schedule.mjs', ['--run', 'train'], Object.fromEntries(Object.keys(m.own).map((k) => [k, env[/** @type {keyof typeof env} */ (k)]])));
  put(local);
  assert.match(hook(), /was not moved to origin\/main: the fetch failed/, 'with no App and no login');

  put({ ...local, RT_GITHUB_APP_FILE: m.github.file });
  const first = m.advance();
  assert.match(hook(), /was not moved to origin\/main: no release is recorded as activated/);
  assert.equal(m.git(m.checkout, 'rev-parse', 'origin/main'), first);
  assert.deepEqual(m.who(), ['app fetch']);
  const caught = m.advance();
  const catchUp = m.node('train/catch-up.mjs', [], Object.fromEntries(Object.keys(m.own).map((k) => [k, env[/** @type {keyof typeof env} */ (k)]])));
  assert.match(catchUp.stdout, /not moved to origin\/main: no release is recorded as activated/, catchUp.stderr);
  assert.equal(m.git(m.checkout, 'rev-parse', 'origin/main'), caught, 'the same move, run by hand');
  assert.deepEqual(m.who(), ['app fetch']);
  const second = m.advance();
  const ran = night();
  assert.equal(ran.status, 0, ran.stderr);
  assert.match(ran.stdout, /no train branch is ahead of main/);
  assert.equal(m.git(m.checkout, 'rev-parse', 'origin/main'), second);
  assert.deepEqual(m.who(), ['app fetch']);

  m.git(m.checkout, 'config', 'http.extraHeader', 'Authorization: Basic dGhlaXJz');
  assert.match(hook(), /was not moved to origin\/main: git does not go out as the factory's account: http\.extraheader sends an Authorization header/);
  const refused = night();
  assert.deepEqual([refused.status, refused.stdout], [1, "!! git does not go out as the factory's account: http.extraheader sends an Authorization header, and git would sign in with that: take it out: nothing ran\n"]);
  assert.deepEqual(m.who(), []);
});
