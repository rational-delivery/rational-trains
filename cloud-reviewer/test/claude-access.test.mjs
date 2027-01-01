import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { checkEnv, childEnv, reviewResult } from '../claude-pr.mjs';
import { reviewTrainPr } from '../lib/claude-train-pr.mjs';
import { config, conductorCommand, HAND } from '../../train/dispatch.mjs';
import { choiceOf, KEY_HELPER, lineAccount } from '../../train/conductor-start.mjs';
import { cli } from '../../train/usage.mjs';
import { keysStep } from '../../train/setup/steps/20-keys.mjs';
import { step as accessStep } from '../../train/setup/steps/25-claude-access.mjs';
import { main as wizard } from '../../train/setup/wizard.mjs';
import { ENV_FILE, loadSettings, OLD_MACHINE_NAMES, TEST_REAL_HOME } from '../../lib/settings.mjs';
import { fakeUsage, gateEnv, gateHome, LIMITED } from './fake-usage-endpoint.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { issueSaid } from '../../ci/test/fixtures/issue-gh.mjs';

const KEY = ['stand', 'in', 'anthropic', 'key', '206'].join('-');
const OTHER = ['another', 'stand', 'in', 'key'].join('-');
const TWO = 'main=~/.claude,family=~/.claude-family';
const NO_REPO = { head: () => 'c0ffee00'.padEnd(40, '0'), files: () => [], resolve: () => null, version: () => null };
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const PROVIDER = /^(ANTHROPIC_|CLAUDE_CODE_USE_|CLAUDE_CODE_OAUTH)/;

function machine({ keyInLoader = false } = {}) {
  const home = tmp('claude-access-');
  const out = path.join(home, 'claude.env');
  const claude = path.join(home, 'claude');
  fs.writeFileSync(claude, `#!/bin/sh\nenv > ${JSON.stringify(out)}\n`, { mode: 0o755 });
  const local = path.join(home, '.config', OLD_MACHINE_NAMES.dir);
  fs.mkdirSync(local, { recursive: true });
  if (keyInLoader) fs.writeFileSync(path.join(local, 'dispatch-keytest.env'), `ANTHROPIC_API_KEY=${KEY}\n`, { mode: 0o600 });
  const shellEnv = { HOME: home, PATH: '/usr/bin:/bin', RT_DEPLOYMENT: 'keytest', [TEST_REAL_HOME]: path.join(home, 'elsewhere') };
  const run = (c, extra = {}) => {
    const args = conductorCommand(c, 708, '🟢');
    const tail = args.slice(args.indexOf('bash'));
    const r = spawnSync(tail[0], tail.slice(1), { env: { ...shellEnv, ...extra }, encoding: 'utf8', timeout: 30_000 });
    const seen = fs.existsSync(out) ? Object.fromEntries(fs.readFileSync(out, 'utf8').split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)])) : null;
    fs.rmSync(out, { force: true });
    return { args, r, seen };
  };
  const c = (access) => config({ HOME: home, DISPATCH_CHECKOUT: home, DISPATCH_CLAUDE: claude, ...(access ? { RT_CLAUDE_ACCESS: access } : {}) });
  return { home, claude, c, run, done: () => fs.rmSync(home, { recursive: true, force: true }) };
}

// protects: unset or subscription, the conductor's env drops the key its login shell holds, and nothing else of it changes
test('#206 subscription or unset: -u ANTHROPIC_API_KEY, and the conductor never sees the key its shell holds', () => {
  const m = machine();
  try {
    const sub = m.c('subscription');
    const unset = m.c(null);
    for (const c of [sub, unset]) {
      const { args, r, seen } = m.run(c, { ANTHROPIC_API_KEY: KEY, CLAUDE_CODE_OAUTH_TOKEN: OTHER });
      assert.equal(r.status, 0, r.stderr);
      const at = args.indexOf('bash');
      assert.deepEqual(args.slice(at, at + 6), ['bash', '-lc', 'exec "$0" "$@"', 'env', '-u', 'ANTHROPIC_API_KEY']);
      assert.ok(!args.some((a) => a.includes('ANTHROPIC_API_KEY=')), 'no key set');
      assert.ok(!args.includes('--settings') && args.includes('--remote-control'), 'no key helper, and Remote Control as before');
      assert.ok(seen && !('ANTHROPIC_API_KEY' in seen), "the key the shell held is not the conductor's");
      assert.equal(seen.CLAUDE_CODE_OAUTH_TOKEN, OTHER, "the subscription's token passes as before");
    }
  } finally {
    m.done();
  }
});

// protects: api-key, claude asks the loader for the key itself, so neither an argument nor its environment holds it, and no dialog asks
test('#206 api-key: the conductor line holds the loader call and no key; claude gets the key from its helper alone', () => {
  const m = machine({ keyInLoader: true });
  try {
    fs.writeFileSync(path.join(m.home, '.bash_profile'), 'export ANTHROPIC_BASE_URL=https://example.invalid\n');
    const { args, r, seen } = m.run(m.c('api-key'), { ANTHROPIC_API_KEY: OTHER, ANTHROPIC_AUTH_TOKEN: OTHER, CLAUDE_CODE_OAUTH_TOKEN: OTHER, CLAUDE_CODE_USE_BEDROCK: '1' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(KEY_HELPER, /^\S+ \S+\/lib\/settings\.mjs ANTHROPIC_API_KEY$/);
    assert.deepEqual(JSON.parse(args[args.indexOf('--settings') + 1]), { apiKeyHelper: KEY_HELPER });
    assert.ok(args.includes('-u') && !args.includes('--remote-control'), 'no env key, and no Remote Control, which needs a claude.ai login');
    assert.ok(!args.some((a) => a.includes(KEY) || a.includes(OTHER)), 'no argument, so no ps line, holds a key');
    assert.deepEqual(Object.keys(seen).filter((k) => PROVIDER.test(k)), [], "no key, token or other provider in the conductor's environment, the login profile's included");
    const helper = spawnSync('sh', ['-c', KEY_HELPER], { env: seen, encoding: 'utf8' });
    assert.equal(helper.stdout.trim(), KEY, 'its helper, in its environment, reads the key from the loader');
  } finally {
    m.done();
  }
  const none = machine();
  try {
    const { seen } = none.run(none.c('api-key'));
    const helper = spawnSync('sh', ['-c', KEY_HELPER], { env: seen, encoding: 'utf8' });
    assert.deepEqual([helper.status, helper.stdout], [1, ''], 'no key: the helper gives none');
  } finally {
    none.done();
  }
});

function loaderWith(lines) {
  const root = tmp('claude-access-loader-');
  fs.writeFileSync(path.join(root, ENV_FILE), lines.map((l) => `${l}\n`).join(''), { mode: 0o600 });
  return { settings: loadSettings({ env: {}, root, repoRoot: root, localDir: null, probes: { metadata: () => null, gcloud: () => null, gitRemote: () => null } }), done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

// protects: the Sonnet child holds exactly the access chosen: the loader's key and no other provider name, or none of the key
test("#206 the Sonnet reviewer's child: the loader's key alone under api-key, never the key under the subscription", () => {
  const parent = { PATH: '/usr/bin', HOME: '/home/operator', ANTHROPIC_API_KEY: OTHER, ANTHROPIC_BASE_URL: 'https://example.invalid', ANTHROPIC_AUTH_TOKEN: OTHER, CLAUDE_CODE_OAUTH_TOKEN: OTHER, CLAUDE_CODE_USE_BEDROCK: '1' };
  const key = loaderWith(['RT_CLAUDE_ACCESS=api-key', `ANTHROPIC_API_KEY=${KEY}`]);
  const sub = loaderWith(['RT_CLAUDE_ACCESS=subscription', `ANTHROPIC_API_KEY=${KEY}`]);
  const empty = loaderWith(['RT_CLAUDE_ACCESS=api-key']);
  try {
    const child = childEnv('sonnet', parent, { settings: key.settings });
    assert.deepEqual(child, { PATH: '/usr/bin', HOME: '/home/operator', ANTHROPIC_API_KEY: KEY });
    assert.doesNotThrow(() => checkEnv('sonnet', child, 'api-key'));
    assert.throws(() => checkEnv('sonnet', { ...child, ANTHROPIC_BASE_URL: 'https://example.invalid' }, 'api-key'), /has ANTHROPIC_BASE_URL/);
    assert.throws(() => checkEnv('sonnet', { ...child, CLAUDE_CODE_OAUTH_TOKEN: OTHER }, 'api-key'), /has CLAUDE_CODE_OAUTH_TOKEN/);
    assert.throws(() => checkEnv('sonnet', { PATH: '/usr/bin' }, 'api-key'), /has no ANTHROPIC_API_KEY/);
    assert.throws(() => checkEnv('sonnet', child, 'subscription'), /has ANTHROPIC_API_KEY/);
    assert.throws(() => childEnv('sonnet', parent, { settings: empty.settings }), (e) => /no ANTHROPIC_API_KEY: put it in rational-trains\.env/.test(e.message) && !e.message.includes(KEY));

    const own = childEnv('sonnet', parent, { settings: sub.settings });
    assert.deepEqual(own, { PATH: '/usr/bin', HOME: '/home/operator', CLAUDE_CODE_OAUTH_TOKEN: OTHER });
    assert.doesNotThrow(() => checkEnv('sonnet', own, 'subscription'));
  } finally {
    for (const l of [key, sub, empty]) l.done();
  }
});

// protects: under api-key the gate reads no window and asks no endpoint, both windows `none on this plan`, which is room
test("#206 api-key: the gate's two windows read none on this plan, its account api-key, and no endpoint is asked", async () => {
  const env = { HOME: '/nowhere', RT_CLAUDE_ACCESS: 'api-key', RT_CLAUDE_ACCOUNTS: TWO };
  assert.deepEqual(await cli(['--account', 'family'], env), ['none on this plan', 'none on this plan', 'API key: no usage window', 'account: api-key']);
  assert.deepEqual(await cli(['--best'], env), ['api-key']);
  const usage = await fakeUsage([LIMITED, LIMITED, LIMITED]);
  const h = gateHome();
  try {
    const r = spawnSync('bash', [path.join(systemRoot(), 'train/gate.sh'), '--check'], { env: gateEnv(h, usage, { RT_CLAUDE_ACCESS: 'api-key' }), encoding: 'utf8', timeout: 60_000 });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /5h window: none on this plan \(API key: no usage window\)$/m);
    assert.match(r.stdout, /^weekly window: none on this plan$/m);
    assert.equal(r.stdout.trim().split('\n').at(-1), 'GATE: GO');
    assert.equal(usage.requests(), 0);
  } finally {
    usage.close();
    h.done();
  }
});

// protects: under api-key no account is chosen or gated, even a train's own line, and the start names the access
test('#206 api-key: no Claude account is chosen, and the start names the access, never a value', () => {
  const home = tmp('claude-access-start-');
  try {
    for (const dir of ['.claude', '.claude-family']) {
      fs.mkdirSync(path.join(home, dir));
      fs.writeFileSync(path.join(home, dir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: `stand-in-${dir}` } }));
    }
    const c = config({ HOME: home, DISPATCH_CHECKOUT: home, DISPATCH_GH: 'GH', DISPATCH_TMUX: 'TMUX', DISPATCH_CLAUDE: '/home/x/.local/bin/claude', RT_CLAUDE_ACCESS: 'api-key', RT_CLAUDE_ACCOUNTS: TWO, ANTHROPIC_API_KEY: KEY });
    const calls = [];
    const run = (cmd, args) => {
      calls.push([cmd, ...args].join(' '));
      if (cmd === 'GH') return { status: 0, stdout: issueSaid('**State:** ready\n**Claude account:** family\n'), stderr: '' };
      if (cmd === 'TMUX') return { status: 1, stdout: '', stderr: 'no server running\n' };
      throw new Error(`unexpected call: ${cmd} ${args.join(' ')}`);
    };
    assert.equal(choiceOf(c, run, []), null);
    assert.equal(lineAccount('**Claude account:** family\n', 708, { HOME: home, RT_CLAUDE_ACCESS: 'api-key', RT_CLAUDE_ACCOUNTS: TWO }), null);
    const line = HAND.start(c, run, () => true, 708, '🟢', { dry: true, now: new Date('2026-11-04T09:00:00Z'), sleep: () => {}, repo: () => NO_REPO });
    assert.match(line, /^would start #708: .*; Claude access: API key; plan vs main c0ffee00/);
    assert.doesNotMatch(line, /Claude account|CLAUDE_CONFIG_DIR|--remote-control/);
    assert.match(line, /\/claude --settings '\{"apiKeyHelper":/);
    assert.ok(!line.includes(KEY));
    assert.deepEqual(calls.map((x) => x.split(' ')[0]), ['GH', 'TMUX', 'TMUX'], 'no usage read and no gate for an account (tmux asked on the socket and its old name)');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

function scratch(lines) {
  const root = tmp('claude-access-wizard-');
  spawnSync('git', ['-C', root, 'init', '-q']);
  fs.writeFileSync(path.join(root, '.gitignore'), `${ENV_FILE}\n`);
  fs.writeFileSync(path.join(root, ENV_FILE), lines.map((l) => `${l}\n`).join(''), { mode: 0o600 });
  const said = [];
  const steps = (claude) => [keysStep(() => ({ claude: () => claude, gh: () => null, gcloud: () => null, codex: () => null, wrangler: () => null, deepseekFile: () => null, kimiFile: () => null, supabaseFile: () => null })), accessStep];
  const io = (env) => ({ root, home: root, env, dryRun: false, tty: false, run: () => ({ status: 0, stdout: '', stderr: '' }), gh: () => assert.fail('gh was asked'), say: (l) => said.push(l), ask: async () => false, settings: () => loadSettings({ env, root, localDir: null, repoRoot: root }) });
  const go = async ({ env = {}, claude = null, argv = [] } = {}) => {
    said.length = 0;
    const status = await wizard(argv, { io: io(env), steps: steps(claude) });
    return { status, text: said.join('\n'), file: fs.readFileSync(path.join(root, ENV_FILE), 'utf8') };
  };
  return { go, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

// protects: the step writes api-key only for a key with no subscription, nothing with both, and refuses a stale api-key beside one
test("#206 the wizard's claude-access step writes api-key for a key alone, and nothing beside the subscription", async () => {
  const s = scratch([`ANTHROPIC_API_KEY=${KEY}`]);
  try {
    const both = await s.go({ claude: '`claude auth status`: the subscription' });
    assert.equal(both.status, 0, both.text);
    assert.match(both.text, /^Claude: the subscription runs; nothing written$/m);
    assert.doesNotMatch(both.file, /RT_CLAUDE_ACCESS/);

    const dry = await s.go({ argv: ['--dry-run'] });
    assert.match(dry.text, /^would write rational-trains\.env: no subscription, so Claude runs on ANTHROPIC_API_KEY, billed per token$/m);
    assert.match(dry.text, /^ {2}\+ RT_CLAUDE_ACCESS=api-key$/m);
    assert.doesNotMatch(dry.file, /RT_CLAUDE_ACCESS/);

    const alone = await s.go();
    assert.equal(alone.status, 0, alone.text);
    assert.match(alone.file, /^RT_CLAUDE_ACCESS=api-key$/m);
    assert.match(alone.text, /^✅ read back: Claude runs on the API key$/m);
    assert.match((await s.go()).text, /^Claude: runs on the API key, as your settings already say; nothing written$/m);

    const stale = await s.go({ claude: '`claude auth status`: the subscription' });
    assert.equal(stale.status, 1);
    assert.match(stale.text, /^❌ your settings run Claude on the API key, though your subscription is there: take the line `RT_CLAUDE_ACCESS=api-key` out of rational-trains\.env, so the key is never used, then run this step again$/m);
    for (const r of [both, dry, alone, stale]) assert.ok(!r.text.includes(KEY), 'no key is shown');
  } finally {
    s.done();
  }
  const neither = scratch([]);
  try {
    const r = await neither.go();
    assert.match(r.text, /^➖ the keys step found no Claude: nothing written$/m);
    assert.equal(r.file, '');
    const envOnly = await neither.go({ env: { ANTHROPIC_API_KEY: KEY } });
    assert.equal(envOnly.status, 1);
    assert.match(envOnly.text, /^❌ ANTHROPIC_API_KEY is in your shell's environment alone, where the trains cannot read it: put it in rational-trains\.env yourself, then run this step again$/m);
    assert.equal(envOnly.file, '', "the conductor's helper could not find it: nothing written");
  } finally {
    neither.done();
  }
});

function merged() {
  const repo = tmp('claude-access-train-');
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' } }).trim();
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'a.js'), 'export const a = 1;\n');
  git('add', '-A');
  git('commit', '-qm', 'base');
  git('checkout', '-qb', 'feat/1');
  fs.writeFileSync(path.join(repo, 'a.js'), 'export const a = 2;\n');
  git('commit', '-qam', 'feat');
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-ff', '-m', 'Merge pull request #901 from o/feat/1', 'feat/1');
  return { repo, merge: git('rev-parse', 'HEAD'), done: () => fs.rmSync(repo, { recursive: true, force: true }) };
}

// protects: an api-key review records the platform key's billing, the car's row and the train-level result alike
test("#206 api-key: each review's billing is the platform key's, the car's row and the train-level result", async () => {
  const summary = { kind: 'claude-review', reviewer: 'sonnet', harness: 'agentic', model: 'claude-sonnet-5-5', effort: 'high', pr: 7, base: 'a'.repeat(40), head: 'b'.repeat(40), gate: 'PASS', kept: [], dropped: [], readable: 1, changedRead: 1, seconds: 9, costUsd: 0.2, billing: 'platform key', usage: null };
  assert.equal(reviewResult(summary, { repo: 'acme/widgets', now: new Date('2026-11-04T09:00:00Z'), version: null }).rows.review_runs[0].billing, 'platform key');
  assert.equal(reviewResult({ ...summary, billing: 'subscription' }, { repo: 'acme/widgets', version: null }).rows.review_runs[0].billing, 'subscription');

  const w = merged();
  const out = tmp('claude-access-out-');
  try {
    const stdout = `${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'NO FINDINGS', num_turns: 1, total_cost_usd: 0.3 })}\n`;
    const ctx = { out, repo: w.repo, checkout: w.repo, alias: 'claude-opus-5-5', served: 'claude-opus-5-5', effort: 'xhigh', timeoutMs: 1000, to: w.merge, allFiles: ['a.js'] };
    const once = (access) => reviewTrainPr({ pr: 901, merge: w.merge, title: 'a change' }, ctx, { reviewer: 'claude', runAs: 'sonnet', envOf: () => ({}), priceOf: (ev) => ({ costUsd: ev.costUsd }), clean: (t) => t, run: async () => ({ code: 0, signal: null, error: null, stdout, stderr: '' }), access });
    assert.equal((await once('api-key')).billing, 'platform key');
    assert.equal('billing' in (await once('subscription')), false, "the subscription's run reads as the reviewer's default");
  } finally {
    w.done();
    fs.rmSync(out, { recursive: true, force: true });
  }
});
