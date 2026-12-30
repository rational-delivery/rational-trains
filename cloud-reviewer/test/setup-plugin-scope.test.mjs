import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { catalog, CLAUDE_SETTINGS, pluginVerdict, readClaudeSettings } from '../../lib/plugin-settings.mjs';
import { POINTER_READERS_SINCE } from '../../lib/plugin-version.mjs';
import { loadSettings } from '../../lib/settings.mjs';
import { tagOf } from '../../train/dispatch-cron.mjs';
import { step } from '../../train/setup/steps/45-plugin.mjs';
import { main as wizard } from '../../train/setup/wizard.mjs';

const cat = catalog();
const own = { model: 'opus', skillOverrides: { mine: 'name-only' }, enabledPlugins: { 'other@market': true } };
const put = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
};
const textOf = (out) => out.lines.map((l) => l.text).join('\n');

function machine(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-plugin-scope-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home');
  const root = path.join(dir, 'product');
  const accounts = ['.claude', '.claude-family'].map((name) => path.join(home, name));
  const productFile = path.join(root, CLAUDE_SETTINGS);
  const files = [productFile, ...accounts.map((a) => path.join(a, 'settings.json'))];
  put(path.join(root, 'rational-trains', 'VERSION'), `${POINTER_READERS_SINCE}\n`);
  put(path.join(root, 'rational-trains.copy'), 'source example-owner/example-system\ncommit 0000000\n');
  for (const file of files) put(file, own);
  let schedule = '';
  const said = [];
  const env = { HOME: home, RT_PLATFORM_STANDIN: 'linux', RT_CLAUDE_ACCOUNTS: 'main=~/.claude,family=~/.claude-family' };
  const run = (file, args) => {
    if (file === 'crontab') return { status: 0, stdout: schedule, stderr: '' };
    assert.equal(file, 'git', 'the fixture never calls an account or service tool');
    const r = spawnSync(file, args, { encoding: 'utf8', env: { ...process.env, ...env }, timeout: 30_000 });
    return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  };
  const ctx = { steps: ['plugin'], facts: {} };
  const io = { root, home, env, dryRun: false, tty: false, run, say: (line) => said.push(line), ask: async () => true, prompt: async () => assert.fail('a nonterminal run cannot prompt'), settings: () => loadSettings({ env, root: null, localDir: null, repoRoot: root }) };
  const facts = () => step.detect(io, ctx);
  return {
    root, home, accounts, productFile, io, said,
    question: () => step.questions(facts(), ctx)[0],
    answer: (register) => step.apply(facts(), { register }, io, ctx),
    bytes: () => files.map((file) => fs.readFileSync(file, 'utf8')),
    obstruct: (state) => {
      const other = path.join(dir, state === 'old' ? 'old-product' : 'gone-product');
      if (state === 'old') {
        put(path.join(other, 'rational-trains', 'VERSION'), '0.8.13\n');
        assert.equal(run('git', ['-C', other, 'init', '-q']).status, 0);
        assert.equal(run('git', ['-C', other, 'remote', 'add', 'origin', 'https://github.com/example-owner/old-product.git']).status, 0);
      }
      schedule = `4-59/20 * * * * '${path.join(other, 'rational-trains/train/dispatch.sh')}' --tick  ${tagOf(path.basename(other))}\n`;
      return other;
    },
  };
}

// protects: a previous user answer silently moving to project, or incomplete instructions stranding teammates without skills; separate file because setup-plugin-settings.test.mjs is already long (integration)
for (const state of ['old', 'gone']) {
  test(`[2900-1d02de] the whole wizard after user preserves all settings with another deployment ${state === 'old' ? 'at 0.8.13' : 'gone'}`, async (t) => {
    const m = machine(t);
    assert.equal(await wizard([], { io: m.io, steps: [step], answers: { 'plugin.register': 'user' } }), 0, m.said.join('\n'));
    assert.equal(m.question().current, 'user');
    const other = m.obstruct(state);
    const blocked = m.question();
    assert.ok(blocked.why.includes(state === 'old' ? 'example-owner/old-product (0.8.13)' : other), blocked.why);
    const before = m.bytes();
    m.said.length = 0;
    assert.equal(await wizard([], { io: m.io, steps: [step] }), 0, m.said.join('\n'));
    assert.deepEqual(m.bytes(), before, 'a whole nonterminal rerun must preserve the product and every account byte for byte');
    const question = m.question();
    assert.equal(question.current, 'skip');
    assert.match(question.why, /account.*(?:stay|kept|unchanged|as (?:it|they) (?:is|are))/i);
    assert.ok(question.why.includes(state === 'old' ? 'example-owner/old-product (0.8.13)' : other), question.why);
    assert.ok(question.why.includes('rt upgrade'), question.why);
  });
}

test('[2900-3489a7] project then user names both forms of the system skill overrides to remove from the product', (t) => {
  const m = machine(t);
  assert.equal(m.answer('project').status, 0);
  const before = fs.readFileSync(m.productFile, 'utf8');
  const out = m.answer('user');
  assert.equal(out.status, 0, textOf(out));
  assert.equal(fs.readFileSync(m.productFile, 'utf8'), before, 'the removal is the person’s decision');
  const guidance = out.lines.find((l) => l.text.includes('enabledPlugins') && l.text.includes('extraKnownMarketplaces') && !l.text.trim().startsWith('+'))?.text ?? '';
  assert.match(guidance, /skillOverrides/);
  assert.ok(guidance.includes(`${cat.plugin}:`), guidance);
  assert.match(guidance, /bare|(?<!:)<name>/);
  assert.equal(readClaudeSettings(m.root).skillOverrides.mine, 'name-only');
});

test('[2900-3489a7] the two-scope warning also names the product skill overrides when recommending product removal', (t) => {
  const m = machine(t);
  assert.equal(m.answer('project').status, 0);
  put(path.join(m.accounts[0], 'settings.json'), {
    enabledPlugins: { [cat.key]: true },
    extraKnownMarketplaces: { [cat.marketplace]: { source: { source: 'github', repo: 'example-owner/example-system' } } },
  });
  const result = pluginVerdict(m.root, 'rational-trains/', { account: m.accounts[0] });
  assert.equal(result.warn, true, result.note);
  assert.match(result.note, /skillOverrides/);
  assert.ok(result.note.includes(`${cat.plugin}:`), result.note);
  assert.match(result.note, /bare|(?<!:)<name>/);
  assert.equal(readClaudeSettings(m.root).skillOverrides.mine, 'name-only');
});

test('[2900-d09af1] project read-back and Next steps tell an account with the marketplace to skip add and run install', (t) => {
  const m = machine(t);
  const out = m.answer('project');
  assert.equal(out.status, 0, textOf(out));
  for (const line of [out.lines.find((l) => l.text.startsWith('read back:'))?.text ?? '', out.next?.map((n) => n.what).join('\n') ?? '']) {
    assert.match(line, /(?:already|existing).*marketplace|marketplace.*(?:already|existing)/i);
    assert.match(line, /(?:skip|omit|leave out|only|second)/i);
    assert.match(line, /install|plugin/i);
  }
  assert.deepEqual(out.next?.find((n) => n.argv?.includes('install'))?.argv, ['claude', 'plugin', 'install', cat.key, '--scope', 'project']);
});
