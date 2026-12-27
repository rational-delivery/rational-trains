import '../../lib/test-names.mjs';
import { after, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { refuseRealHome, stateDir, underTest } from '../../lib/files.mjs';
import { applyPointers, MARKER } from '../../lib/skill-pointers.mjs';
import { runner } from '../../lib/command-result.mjs';
import { main as uninstall } from '../../train/uninstall.mjs';

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'real-home-1348-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
// The account's own home as the passwd file gives it, a throwaway here: no test runs anything on this machine's.
const person = path.join(dir, 'person');
const passwd = os.userInfo();
mock.method(os, 'userInfo', () => ({ ...passwd, homedir: person }));
const ARMED = { NODE_TEST_CONTEXT: 'child-v8' };
const REFUSED = /^Error: under a test, .+ is in .+, this account's own home \(#1348\)/;

const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const tree = (/** @type {string} */ at) => (fs.existsSync(at) ? fs.readdirSync(at, { recursive: true }).map(String).sort() : []);

/** @param {string} home */
function deployed(home) {
  const where = fs.mkdtempSync(path.join(dir, 'm-'));
  const root = path.join(where, 'product');
  fs.mkdirSync(root);
  for (const [f, text] of [['.gitignore', 'rational-trains.env\n'], ['app.js', 'product\n']]) fs.writeFileSync(path.join(root, f), text);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'product');
  git(where, 'init', '-q', '--bare', '-b', 'main', path.join(where, 'origin.git'));
  git(root, 'remote', 'add', 'origin', path.join(where, 'origin.git'));
  git(root, 'push', '-q', 'origin', 'main');
  fs.writeFileSync(path.join(root, 'rational-trains.env'), 'RT_DEPLOYMENT=shop\n');
  const state = stateDir(home, 'shop');
  fs.mkdirSync(path.join(state, 'conductors'), { recursive: true });
  git(root, 'worktree', 'add', '-q', '--detach', path.join(state, 'conductors', '1192'));
  for (const f of ['heartbeat-1192.json', 'lanes-1192.json', 'health.json', 'journal.db']) fs.writeFileSync(path.join(state, f), '{}\n');
  const inbox = path.join(path.dirname(path.dirname(state)), 'inbox-shop', 'processed');
  fs.mkdirSync(inbox, { recursive: true });
  fs.writeFileSync(path.join(inbox, 'car-result-1192.json'), '{}\n');
  /** @type {string[]} */
  const asked = [];
  const run = (/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {any} */ o = {}) => (cmd === 'git' ? runner(cmd, args, o) : (asked.push([cmd, ...args].join(' ')), { status: cmd === 'crontab' ? 0 : 1, stdout: '', stderr: 'a stand-in', error: null }));
  const env = { PATH: String(process.env.PATH), HOME: home, TMUX_TMPDIR: path.join(where, 'tmux') };
  /** @type {string[]} */
  const said = [];
  /** @param {Record<string, string>} [more] */
  const go = (more = {}) => uninstall(['--root', root], { env: { ...env, ...more }, home, run, say: (l) => said.push(l) });
  return { root, state, asked, go, text: () => said.join('\n') };
}

// protects: #1348 a removal in the account's own home let through under a test because the test's HOME is elsewhere
test("under a test the guard refuses the passwd home and what is in it, through a link too; a temp folder inside it and every other place pass", () => {
  const state = path.join(person, '.rational-trains');
  fs.mkdirSync(path.join(state, 'deployments', 'shop'), { recursive: true });
  assert.ok(underTest(), 'node --test, or lib/test-names.mjs');
  for (const p of [person, state, path.join(state, 'deployments', 'shop', 'journal.db'), `${person}${path.sep}..${path.sep}person${path.sep}.cache`]) assert.throws(() => refuseRealHome(p, ARMED), REFUSED, p);
  const elsewhere = path.join(dir, 'home', '.rational-trains');
  assert.equal(refuseRealHome(elsewhere, ARMED), elsewhere);
  assert.equal(refuseRealHome(`${person}-2`, ARMED), `${person}-2`, 'a folder beside it whose name starts with its own');
  assert.throws(() => refuseRealHome(state, { RT_TEST_REAL_HOME: path.join(dir, 'home') }), REFUSED, "a test file run as node <file>, by lib/test-names.mjs's mark");
  assert.equal(refuseRealHome(state, {}), state, 'no test: the uninstall a person runs on their own machine');
  const linked = path.join(dir, 'linked');
  fs.symlinkSync(state, linked);
  assert.throws(() => refuseRealHome(path.join(linked, 'deployments'), ARMED), REFUSED, 'a folder reached through a link');
  assert.throws(() => refuseRealHome(linked, ARMED), REFUSED, '[1832-e0ed8c] a link judged where it leads');
  assert.equal(refuseRealHome(linked, ARMED, { link: true }), linked, 'the link itself, removed as a link, by its own folder');
  const temp = path.join(person, 'tmp');
  fs.mkdirSync(temp);
  const tmpdir = mock.method(os, 'tmpdir', () => temp);
  try {
    const own = path.join(temp, 'rt-test-home-1', '.rational-trains');
    assert.equal(refuseRealHome(own, ARMED), own, "a test's HOME where the temp folder is inside the account's home");
    assert.throws(() => refuseRealHome(state, ARMED), REFUSED, 'the rest of that home');
  } finally {
    tmpdir.mock.restore();
  }
});

// protects: #1348 a test's uninstall on the account's own HOME removing a live deployment's state, its conductors' worktrees and its inbox
test("the uninstall under a test refuses the account's own HOME with nothing written, there or in the product", () => {
  const m = deployed(person);
  const before = [tree(person), git(m.root, 'status', '--porcelain', '--ignored'), git(m.root, 'branch', '--list'), git(m.root, 'worktree', 'list', '--porcelain')];
  assert.equal(m.go(), 2, m.text());
  assert.match(m.text(), /^uninstall: refused, nothing written: under a test, .+ is in .+, this account's own home \(#1348\)/);
  assert.deepEqual([tree(person), git(m.root, 'status', '--porcelain', '--ignored'), git(m.root, 'branch', '--list'), git(m.root, 'worktree', 'list', '--porcelain')], before);
  assert.deepEqual(m.asked, [], 'no tool asked, the crontab and tmux among them');
});

// protects: [1832-e0ed8c] an uninstall whose --root is a link into the account's own home, removing the checkout it leads to
test("the uninstall under a test refuses a root that is a link into the account's own home, with nothing written", () => {
  const product = path.join(person, 'product');
  fs.mkdirSync(product, { recursive: true });
  fs.writeFileSync(path.join(product, 'app.js'), 'product\n');
  git(product, 'init', '-q', '-b', 'main');
  git(product, 'add', '-A');
  git(product, 'commit', '-qm', 'product');
  const root = path.join(fs.mkdtempSync(path.join(dir, 'l-')), 'product');
  fs.symlinkSync(product, root);
  const home = fs.mkdtempSync(path.join(dir, 'h-'));
  const said = [];
  const before = [tree(product), git(product, 'status', '--porcelain', '--ignored'), git(product, 'branch', '--list')];
  assert.equal(uninstall(['--root', root], { env: { PATH: String(process.env.PATH), HOME: home }, home, say: (l) => said.push(l) }), 2, said.join('\n'));
  assert.ok(said.join('\n').startsWith(`uninstall: refused, nothing written: under a test, ${root} is in ${person}, this account's own home (#1348)`), said.join('\n'));
  assert.deepEqual([tree(product), git(product, 'status', '--porcelain', '--ignored'), git(product, 'branch', '--list')], before);
});

// protects: #1348 a removal the uninstall takes from beside HOME (XDG_CACHE_HOME) reaching the account's own home
test("the uninstall with a temp HOME stops at a cache in the account's own home and leaves it", () => {
  const m = deployed(path.join(dir, 'home'));
  const cache = path.join(person, '.cache', 'rt-cloud-test-shop');
  fs.mkdirSync(cache, { recursive: true });
  fs.writeFileSync(path.join(cache, 'run.json'), '{}\n');
  assert.equal(m.go({ XDG_CACHE_HOME: path.join(person, '.cache') }), 1, m.text());
  assert.ok(m.text().includes(`FAILED: the machine side (under a test, ${cache} is in ${person}`), m.text());
  assert.deepEqual(tree(cache), ['run.json']);
  assert.ok(!fs.existsSync(path.join(m.state, 'heartbeat-1192.json')) && fs.existsSync(path.join(m.state, 'journal.db')), "its own HOME's state went as ever, the journal kept");
});

// protects: [1832-2478aa] a test's skill pointers prune emptying the account's own Claude folders, named by RT_CLAUDE_ACCOUNTS
test("under a test the pointers prune stops at a Claude folder in the account's own home, and lib/test-names.mjs clears RT_CLAUDE_ACCOUNTS", () => {
  const skill = path.join(person, '.claude-work', 'skills', 'gone');
  fs.mkdirSync(skill, { recursive: true });
  fs.writeFileSync(path.join(skill, 'SKILL.md'), `${MARKER}\n`);
  assert.throws(() => applyPointers({ texts: new Map(), folders: [path.join(person, '.claude-work')], prune: true }), REFUSED);
  assert.deepEqual(tree(skill), ['SKILL.md']);
  const names = new URL('../../lib/test-names.mjs', import.meta.url).href;
  const child = spawnSync(process.execPath, ['--import', names, '-e', "process.stdout.write(String(process.env.RT_CLAUDE_ACCOUNTS))"], { encoding: 'utf8', env: { PATH: String(process.env.PATH), RT_CLAUDE_ACCOUNTS: 'work:~/.claude-work' } });
  assert.deepEqual([child.status, child.stdout], [0, 'undefined'], child.stderr);
});

// protects: #1348 a removal added to the uninstall, lib/files.mjs or the pointers prune past the guard
test('every removal in train/uninstall.mjs, lib/files.mjs and lib/skill-pointers.mjs goes through refuseRealHome', () => {
  for (const rel of ['../../train/uninstall.mjs', '../../lib/files.mjs', '../../lib/skill-pointers.mjs']) {
    const text = fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
    const bare = text.split('\n').flatMap((line, i) => (/fs\.(?:rm|rmdir|unlink)(?:Sync)?\((?!refuseRealHome\()|'worktree', '(?:remove|unlock)', (?!refuseRealHome\()/.test(line) ? [`${rel}:${i + 1}`] : []));
    assert.deepEqual(bare, [], rel);
  }
});
