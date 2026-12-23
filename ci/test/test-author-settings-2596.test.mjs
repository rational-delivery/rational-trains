import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { CODEX_MODEL } from '../../cloud-reviewer/codex-train.mjs';
import { testAuthors } from '../../lib/execution-identity.mjs';
import { ConfigError, loadSettings, PRODUCT_FILE } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { flagTest, writeTest } from '../../train/locked-tests.mjs';

const CAR = 2596;
const BASE = 'origin/train/0.8.8.1';
const FILE = 'ci/test/bug-2596.test.mjs';
const FAILS = "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('the bug', () => assert.equal(1 + 1, 3));\n";
const ONE = 'node-tap node --test --test-reporter=tap --test-reporter-destination={report} {file}';
const NO_OTHER = "RT_TEST_AUTHOR_MODELS names no model other than the developer's";
const ANSWER = '{"answer":"locked","why":null}';

/** An author's CLI: its arguments kept in the file `seen` names, a failing test written where it stands. */
const fake = (seen, said) => `#!/usr/bin/env node
const fs = require('node:fs');
fs.readFileSync(0, 'utf8');
fs.writeFileSync(${seen}, JSON.stringify(process.argv.slice(2)));
fs.mkdirSync('ci/test', { recursive: true });
fs.writeFileSync('${FILE}', ${JSON.stringify(FAILS)});
console.log(${JSON.stringify(JSON.stringify(said))});
`;
const FAKES = {
  codex: fake('process.env.RT_FAKE_SEEN', { type: 'item.completed', item: { type: 'agent_message', text: ANSWER } }),
  claude: fake("'../claude.json'", { result: ANSWER }),
};

const here = (env = {}) => loadSettings({ env, root: null, localDir: null, repoRoot: systemRoot() });
const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const placed = (developer, env = {}) => testAuthors(developer, { settings: here(env) });
const otherOf = (developer, env) => placed(developer, env).find((a) => a.author === 'claude-other');

/** A car's worktree off a train branch, both CLIs faked, and what each was started with. */
function car(t, settings) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2596-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const [origin, worktree, bin] = ['origin.git', 'worktree', 'bin'].map((d) => path.join(dir, d));
  execFileSync('git', ['init', '-q', '--bare', origin]);
  execFileSync('git', ['init', '-q', '-b', 'fix/2596-the-bug', worktree]);
  for (const [k, v] of [['user.name', 'Test'], ['user.email', 't@example.com'], ['commit.gpgsign', 'false']]) git(worktree, 'config', k, v);
  fs.writeFileSync(path.join(worktree, '.gitignore'), 'node_modules/\n');
  git(worktree, 'add', '.gitignore');
  git(worktree, 'commit', '-q', '-m', 'start');
  git(worktree, 'remote', 'add', 'origin', origin);
  git(worktree, 'push', '-q', 'origin', 'HEAD:train/0.8.8.1');
  git(worktree, 'fetch', '-q', 'origin');
  fs.mkdirSync(bin);
  for (const [name, text] of Object.entries(FAKES)) fs.writeFileSync(path.join(bin, name), text, { mode: 0o755 });
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, RT_TEST_ONE: ONE, RT_FAKE_SEEN: path.join(dir, 'codex.json'), ...settings };
  const body = '**Bug fix:** yes\n';
  const writes = [];
  const deps = { issue: () => ({ title: 'The bug', body, text: body, labels: [] }), author: () => {}, comment: () => {}, write: async (tables) => void writes.push(tables) || { ok: true }, login: () => ({ login: { kind: 'chatgpt' }, skip: null }), sandbox: () => ({ state: 'ok' }) };
  const seen = (cli) => (fs.existsSync(path.join(dir, `${cli}.json`)) ? JSON.parse(fs.readFileSync(path.join(dir, `${cli}.json`), 'utf8')) : null);
  const write = () => writeTest({ car: CAR, train: 2426, base: BASE, model: 'claude-opus-5-6', worktree, env }, deps);
  const flag = (commit, more = {}) => flagTest({ car: CAR, why: 'wrong', worktree, env: { ...env, ...more } }, { ...deps, revisions: async () => [{ revision: 1, state: 'locked', commit, harness: 'codex', model: 'gpt-6.1-sol', files: [{ path: FILE, blob: git(worktree, 'rev-parse', `HEAD:${FILE}`) }] }] });
  return { dir, seen, write, flag, writes };
}
const after = (args, name) => args[args.indexOf(name) + 1];

// protects: the locked test written by the developer's own model, under any of the names it goes by
test('[2596-dd848d] by default an Opus 5.6 developer gets Sonnet 5.6 and a Sonnet 5.6 developer Opus 5.6, both at high', () => {
  const other = (model) => ({ author: 'claude-other', harness: 'claude-code', model, effort: 'high' });
  assert.deepEqual(otherOf('claude-opus-5-6'), other('claude-sonnet-5-6'));
  for (const sonnet of ['claude-sonnet-5-6', 'claude-sonnet-5-6-20261201', 'claude-sonnet-5-6[1m]', 'sonnet', 'Sonnet[1m]']) assert.deepEqual(otherOf(sonnet), other('claude-opus-5-6'), sonnet);
  assert.deepEqual(otherOf('gpt-6.1-sol'), other('claude-sonnet-5-6'), 'a developer on Codex');
  assert.equal(otherOf('claude-opus-5-6', { RT_TEST_AUTHOR_MODELS: 'claude-opus-5-6, claude-opus-5-5' })?.model, 'claude-opus-5-5', 'another version is another model');
});

// protects: a list of the developer's model alone ending the write, or running the author on that model
test("[2596-002cbe] a list of the developer's model alone places no claude-other, says why, and the next author runs", async (t) => {
  assert.deepEqual(otherOf('claude-opus-5-6', { RT_TEST_AUTHOR_MODELS: 'claude-opus-5-6' }), { author: 'claude-other', harness: 'claude-code', model: null, effort: 'high', skip: NO_OTHER });
  const c = car(t, { RT_TEST_AUTHOR_MODELS: 'claude-opus-5-6', RT_TEST_AUTHORS: 'claude-other,claude-same' });
  const { code, result } = await c.write();
  assert.deepEqual([code, result.by, result.tried], [0, 'claude-same', [`claude-other: ${NO_OTHER}`]], JSON.stringify(result));
  assert.equal(after(c.seen('claude'), '--model'), 'claude-opus-5-6');
});

// protects: an author run at a typed effort whatever the setting says
test("[2596-de45e7] RT_TEST_AUTHOR_EFFORT=xhigh reaches Codex's and Claude's arguments", async (t) => {
  const codex = car(t, { RT_TEST_AUTHOR_EFFORT: 'xhigh', RT_TEST_AUTHORS: 'codex' });
  assert.equal((await codex.write()).code, 0);
  assert.ok(codex.seen('codex').includes('model_reasoning_effort="xhigh"'), codex.seen('codex').join(' '));
  const claude = car(t, { RT_TEST_AUTHOR_EFFORT: 'xhigh', RT_TEST_AUTHORS: 'claude-other' });
  assert.equal((await claude.write()).code, 0);
  assert.deepEqual(['--effort', '--model'].map((f) => after(claude.seen('claude'), f)), ['xhigh', 'claude-sonnet-5-6']);
});

// protects: Codex run quietly at xhigh, or at an effort it refuses, where max was asked
test('[2596-bc16b3] at max no Codex author starts, at the write or at a revision, and the next one does', async (t) => {
  const c = car(t, { RT_TEST_AUTHOR_EFFORT: 'max', RT_TEST_AUTHORS: 'codex,claude-other' });
  const { code, result } = await c.write();
  assert.deepEqual([code, result.by, result.tried], [0, 'claude-other', ['codex: Codex takes no max effort']], JSON.stringify(result));
  assert.equal(after(c.seen('claude'), '--effort'), 'max');
  const flagged = await c.flag(result.commit);
  assert.deepEqual([flagged.code, flagged.result.why], [3, 'Codex takes no max effort']);
  assert.equal(c.seen('codex'), null);
});

// protects: a Codex author or its revision's restart left on the reviewers' model, or the journal naming a model that did not run
test("[2596-95125a] RT_TEST_AUTHOR_CODEX_MODEL is the Codex author's model and its restart's; unset, CODEX_MODEL is", async (t) => {
  for (const [settings, model] of [[{ RT_TEST_AUTHOR_CODEX_MODEL: 'gpt-6.3-astra' }, 'gpt-6.3-astra'], [{}, CODEX_MODEL]]) {
    const c = car(t, { RT_TEST_AUTHORS: 'codex', ...settings });
    const { code, result } = await c.write();
    assert.deepEqual([code, result.model, c.writes[0].locked_tests[0].author_model], [0, model, model], JSON.stringify(result));
    assert.ok(c.seen('codex').includes(`model="${model}"`), c.seen('codex').join(' '));
    fs.rmSync(path.join(c.dir, 'codex.json'));
    await c.flag(result.commit);
    assert.ok(c.seen('codex').includes(`model="${model}"`), 'the restart');
  }
});

// protects: a misspelt value read as the default, or a flag counted before its author can be named
test('[2596-6b59ae] a refused value, from the environment or a file, names its key and starts nothing', async (t) => {
  const bad = [
    ['RT_TEST_AUTHOR_MODELS', 'claude opus'], ['RT_TEST_AUTHOR_MODELS', 'claude-opus-5-6,claude-opus-5-6'], ['RT_TEST_AUTHOR_MODELS', 'claude-opus-5-6,'], ['RT_TEST_AUTHOR_MODELS', 'gpt-6.1-sol'],
    ['RT_TEST_AUTHOR_EFFORT', 'hgh'], ['RT_TEST_AUTHOR_CODEX_MODEL', 'claude-opus-5-6'], ['RT_TEST_AUTHOR_CODEX_MODEL', 'opus'], ['RT_TEST_AUTHOR_CODEX_MODEL', 'gpt 6'],
  ];
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2596-product-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [name, value] of bad) {
    const names = (e) => e instanceof ConfigError && e.variable === name && e.message.includes(`(${name}) is not `);
    assert.throws(() => placed('claude-opus-5-6', { [name]: value }), names, `${name}=${value}`);
    fs.writeFileSync(path.join(root, PRODUCT_FILE), `${name}=${value}\n`);
    assert.throws(() => loadSettings({ env: {}, root: null, localDir: null, repoRoot: root }).get('testAuthorModels'), names, `${name}=${value} in the product file`);
  }
  const c = car(t, { RT_TEST_AUTHORS: 'codex' });
  const { result } = await c.write();
  const before = c.writes.length;
  const flagged = await c.flag(result.commit, { RT_TEST_AUTHOR_EFFORT: 'hgh' });
  assert.deepEqual([flagged.code, flagged.result.state, c.writes.length], [2, 'refused', before]);
  assert.match(String(flagged.result.why), /\(RT_TEST_AUTHOR_EFFORT\)/);
});

// protects: a model id typed beside the settings again, which the next model's release leaves behind
test('[2596-c90aa0] lib/execution-identity.mjs names no Claude model', () => {
  assert.doesNotMatch(fs.readFileSync(path.join(systemRoot(), 'lib/execution-identity.mjs'), 'utf8'), /claude-(?:opus|sonnet)-/);
});
