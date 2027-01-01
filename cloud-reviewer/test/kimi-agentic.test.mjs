import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkEnv, childEnv, claudeArgs, DEEPSEEK_ENDPOINT, KIMI_ENDPOINT, KIMI_TIMEOUT_SECONDS, MODEL_TIERS, noReview, PATHS, priceAgentic, priceKimi, readClaudeEvents } from '../claude-pr.mjs';
import { authFile, effortDefault, LoginError, notLoggedIn, ratesFile, readKey } from '../lib/deepseek.mjs';
import { METHODOLOGY_VERSION } from '../../lib/methodology.mjs';

const RUNNER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'claude-pr.mjs');
// Built at run time: a key-shaped literal is what rational-trains/ci/lib.sh's upload scan refuses.
const KEY = ['sk', `${'kimi'.repeat(10)}1708`].join('-');
const OAUTH = ['sk-ant-oat01', 'y'.repeat(40)].join('-');
const MODEL = 'kimi-k3.1-pro';
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const PARENT = {
  PATH: '/usr/bin:/bin',
  HOME: '/home/operator',
  LANG: 'C.UTF-8',
  TMPDIR: '/tmp',
  CLAUDE_CONFIG_DIR: '/home/operator/.claude',
  CLAUDE_CODE_OAUTH_TOKEN: OAUTH,
  ANTHROPIC_BASE_URL: 'https://proxy.example.invalid',
  ANTHROPIC_API_KEY: 'an-api-key-from-the-shell',
  ANTHROPIC_MODEL: 'claude-haiku-4-5',
  DEEPSEEK_API_KEY: 'a-deepseek-key',
};
const RATES = { read: '2026-10-25', source: 'test', models: { [MODEL]: { input: 2.0, input_cache_hit: 0.2, input_cache_write: 2.0, output: 10.0 } } };
// A recorded run at effort high: 1.6k in, 813k cache read, 112k cache write, 13.3k out (8.1k thinking).
const SPIKE_USAGE = { input_tokens: 1_600, cache_read_input_tokens: 813_000, cache_creation_input_tokens: 112_000, output_tokens: 13_300, output_tokens_details: { thinking_tokens: 8_100 } };
const SPIKE = { type: 'result', subtype: 'success', is_error: false, result: 'No findings.', num_turns: 60, total_cost_usd: 1.45, usage: SPIKE_USAGE, modelUsage: { [MODEL]: { inputTokens: 1_600, outputTokens: 13_300, cacheReadInputTokens: 813_000, cacheCreationInputTokens: 112_000, costUSD: 1.45 } } };

test('Kimi builds its own environment: Moonshot, its key, a fresh home, every tier the one model', () => {
  const home = '/tmp/kimi-agentic-fresh';
  const env = childEnv('kimi', PARENT, { key: KEY, home, model: MODEL });
  assert.equal(KIMI_ENDPOINT, 'https://api.moonshot.ai/anthropic');
  assert.equal(env.ANTHROPIC_BASE_URL, KIMI_ENDPOINT);
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, KEY);
  assert.deepEqual(MODEL_TIERS, ['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL']);
  for (const tier of MODEL_TIERS) assert.equal(env[tier], MODEL, tier);
  assert.deepEqual([env.HOME, env.CLAUDE_CONFIG_DIR, env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC], [home, path.join(home, '.claude'), '1']);
  for (const never of ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'DEEPSEEK_API_KEY']) assert.ok(!(never in env), never);
  assert.ok(!Object.values(env).some((v) => String(v).startsWith('/home/operator')));
  assert.doesNotThrow(() => checkEnv('kimi', env));
  for (const tier of MODEL_TIERS) {
    const unset = { ...env };
    delete unset[tier];
    assert.throws(() => checkEnv('kimi', unset), /every model tier/, `${tier} unset`);
    assert.throws(() => checkEnv('kimi', { ...env, [tier]: 'claude-opus-5-5' }), /every model tier/, `${tier} another model`);
  }
  assert.throws(() => checkEnv('kimi', { ...env, ANTHROPIC_BASE_URL: DEEPSEEK_ENDPOINT }), /ANTHROPIC_BASE_URL/);
  assert.throws(() => checkEnv('kimi', { ...env, CLAUDE_CODE_OAUTH_TOKEN: OAUTH }), /CLAUDE_CODE_OAUTH_TOKEN/);
  assert.throws(() => childEnv('kimi', PARENT, { key: KEY, home }), /model every tier/);
  assert.throws(() => childEnv('kimi', PARENT, { home, model: MODEL }), /Kimi's child needs its key/);
  const deepseek = childEnv('deepseek', PARENT, { key: KEY, home, model: MODEL });
  assert.ok(!MODEL_TIERS.some((tier) => tier in deepseek));
  assert.throws(() => checkEnv('deepseek', { ...deepseek, ANTHROPIC_MODEL: MODEL }), /ANTHROPIC_MODEL/);
  assert.ok(claudeArgs({ model: MODEL, effort: 'high' }).join(' ').includes('--tools Read,Grep,Glob'));
});

test("a Kimi run is priced from its usage at the rates file, the spike's $0.52", () => {
  const ev = readClaudeEvents(JSON.stringify(SPIKE), '/tmp/checkout');
  assert.deepEqual(ev.usage, { input: 926_600, cached: 813_000, cacheWrite: 112_000, output: 13_300, thinking: 8_100 });
  const hand = (813_000 * 0.2 + 1_600 * 2 + 112_000 * 2 + 13_300 * 10) / 1e6;
  assert.equal(Math.round(hand * 100) / 100, 0.52);
  const priced = priceKimi(ev, { rates: RATES, at: '2026-10-25T12:00:00Z', model: MODEL, shown: '~/.config/kimi-rates.json' });
  assert.deepEqual(priced, { costUsd: Math.round(hand * 1000) / 1000, pricedAt: 'flat', costNote: null, rates: { read: '2026-10-25', source: 'test' } });
  assert.equal(priced.costUsd, 0.523);
  assert.notEqual(priced.costUsd, ev.costUsd);
  const dearWrite = { ...RATES, models: { [MODEL]: { ...RATES.models[MODEL], input_cache_write: 4.0 } } };
  assert.equal(priceKimi(ev, { rates: dearWrite, at: '2026-10-25T12:00:00Z', model: MODEL }).costUsd, Math.round((hand + (112_000 * 2) / 1e6) * 1000) / 1000);
  assert.equal(priceKimi(ev, { rates: null, at: '2026-10-25T12:00:00Z', model: MODEL }).costUsd, 0.523, 'with no file of the operator, the catalog');
  const unlisted = priceKimi(ev, { rates: { models: {} }, at: '2026-10-25T12:00:00Z', model: 'kimi-k9', shown: '~/.config/kimi-rates.json' });
  assert.deepEqual([unlisted.costUsd, unlisted.costNote], [null, 'no rate for kimi-k9 (no entry in quality/rates/catalog.json; ~/.config/kimi-rates.json does not name it)']);
  const ds = { models: { 'deepseek-v4-pro': { input: 1, input_cache_hit: 0.1, output: 2 } } };
  const dsEv = readClaudeEvents(JSON.stringify({ ...SPIKE, modelUsage: { 'claude-opus-5-5': SPIKE.modelUsage[MODEL] } }), '/tmp/checkout');
  assert.equal(priceAgentic(dsEv, { rates: ds, at: '2026-10-25T12:00:00Z', alias: 'claude-opus-5-5' }).costUsd, Math.round(((813_000 * 0.1 + 113_600 * 1 + 13_300 * 2) / 1e6) * 1000) / 1000);
});

test("Kimi's key, settings and refusal are its own", () => {
  const dir = tmp('kimi-1708-key-');
  try {
    const file = path.join(dir, 'auth.json');
    const settings = { get: (name) => (name === 'DEEPSEEK_API_KEY' ? 'a-deepseek-key' : null) };
    assert.throws(() => readKey({ provider: 'kimi', settings, oldPlace: () => file }), (e) => e instanceof LoginError && e.message === 'not logged in: run kimi-login');
    fs.writeFileSync(file, JSON.stringify({ DEEPSEEK_API_KEY: 'a-deepseek-key' }), { mode: 0o600 });
    assert.throws(() => readKey({ provider: 'kimi', settings, oldPlace: () => file }), (e) => e.message === notLoggedIn('kimi'));
    fs.writeFileSync(file, JSON.stringify({ KIMI_API_KEY: KEY }), { mode: 0o600 });
    assert.equal(readKey({ provider: 'kimi', settings, oldPlace: () => file }), KEY);
    fs.chmodSync(file, 0o644);
    assert.throws(() => readKey({ provider: 'kimi', file }), (e) => /open to other users \(mode 644\): chmod 600 it, or run kimi-login again/.test(e.message) && !e.message.includes(KEY));
    assert.throws(() => readKey({ provider: 'gemini' }), /no such provider/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.deepEqual(PATHS.kimi, { key: 'kimi_agentic', model: MODEL, billing: 'platform key' });
  assert.deepEqual([effortDefault('kimi'), KIMI_TIMEOUT_SECONDS], ['high', 1800]);
  assert.equal(authFile('kimi'), path.join(os.homedir(), '.kimi', 'auth.json'));
  assert.equal(ratesFile('kimi'), path.join(os.homedir(), '.config', 'kimi-rates.json'));
  assert.match(noReview('kimi', { gate: 'FAIL (exit 1, empty answer)' }), /^Kimi's agentic review did not review/);
  assert.equal(noReview('kimi', { gate: 'PASS (no findings)' }), null);
});

function standIn() {
  const dir = tmp('kimi-1708-run-');
  const repo = path.join(dir, 'repo');
  const bin = path.join(dir, 'bin');
  const seen = path.join(dir, 'seen');
  for (const d of [repo, bin, seen]) fs.mkdirSync(d);
  git(repo, 'init', '-q', '-b', 'main');
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src/app.js'), 'export const a = 1;\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'base');
  git(repo, 'remote', 'add', 'origin', repo);
  git(repo, 'checkout', '-q', '-b', 'feat/x');
  fs.writeFileSync(path.join(repo, 'src/app.js'), 'export const a = 2;\n');
  git(repo, 'commit', '-q', '-am', 'change');
  const head = git(repo, 'rev-parse', 'HEAD');
  const view = { number: 7, title: `A change ${KEY}`, headRefOid: head, headRefName: 'a-branch', baseRefName: 'main', state: 'OPEN' };
  fs.writeFileSync(path.join(bin, 'gh'), `#!${process.execPath}\nprocess.stdout.write(${JSON.stringify(JSON.stringify(view))});\n`, { mode: 0o755 });
  const claude = `#!${process.execPath}
const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('0.0.0 (stand-in)'); process.exit(0); }
let prompt = '';
process.stdin.on('data', (d) => (prompt += d));
process.stdin.on('end', () => {
  fs.writeFileSync(${JSON.stringify(path.join(seen, 'call.json'))}, JSON.stringify({ args, env: process.env, prompt }));
  const key = process.env.ANTHROPIC_AUTH_TOKEN;
  const file = path.join(process.cwd(), 'src/app.js');
  const out = (e) => process.stdout.write(JSON.stringify(e) + '\\n');
  out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: file } }] } });
  out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: fs.readFileSync(file, 'utf8') + ' ' + key }] } });
  out({ type: 'result', subtype: 'success', is_error: false, result: 'NO FINDINGS\\n\\nThe stand-in held ' + key, num_turns: 2, total_cost_usd: 1.45, usage: ${JSON.stringify(SPIKE_USAGE)} });
  process.stderr.write('the stand-in saw ' + key + '\\n');
  process.exit(Number(fs.readFileSync(${JSON.stringify(path.join(seen, 'exit'))}, 'utf8')));
});
`;
  fs.writeFileSync(path.join(bin, 'claude'), claude, { mode: 0o755 });
  const keyFile = path.join(dir, 'auth.json');
  fs.writeFileSync(keyFile, JSON.stringify({ KIMI_API_KEY: KEY }), { mode: 0o600 });
  fs.chmodSync(keyFile, 0o600);
  const ratesPath = path.join(dir, 'kimi-rates.json');
  fs.writeFileSync(ratesPath, JSON.stringify(RATES));
  const cache = path.join(dir, 'cache');
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, XDG_CACHE_HOME: cache, RT_KIMI_KEY_FILE: keyFile, RT_KIMI_RATES_FILE: ratesPath, CLAUDE_CODE_OAUTH_TOKEN: OAUTH, RT_QUALITY_OFF: '1' };
  const run = (exit, extra = {}) => {
    fs.writeFileSync(path.join(seen, 'exit'), String(exit));
    return spawnSync(process.execPath, [RUNNER, '--pr', '7', '--reviewer', 'kimi', '--out', path.join(dir, 'out')], { cwd: repo, env: { ...env, ...extra }, encoding: 'utf8', timeout: 60_000 });
  };
  const written = () =>
    [path.join(dir, 'out'), cache].flatMap((root) => (fs.existsSync(root) ? fs.readdirSync(root, { recursive: true }).map((f) => path.join(root, f)) : [])).filter((f) => fs.statSync(f).isFile()).map((f) => [f, fs.readFileSync(f, 'utf8')]);
  return { dir, head, seen, run, written };
}

test('a Kimi review end to end: the brief, the tools, the tiers, its result, and never the key', () => {
  const s = standIn();
  try {
    const ok = s.run(0);
    assert.equal(ok.status, 0, ok.stderr);
    const call = JSON.parse(fs.readFileSync(path.join(s.seen, 'call.json'), 'utf8'));
    assert.deepEqual(call.args.slice(call.args.indexOf('--tools'), call.args.indexOf('--tools') + 2), ['--tools', 'Read,Grep,Glob']);
    for (const flag of ['--safe-mode', '--restricted', '--strict-mcp-config']) assert.ok(call.args.includes(flag), flag);
    assert.deepEqual([call.args[call.args.indexOf('--model') + 1], call.args[call.args.indexOf('--effort') + 1]], [MODEL, 'high']);
    assert.equal(call.env.ANTHROPIC_BASE_URL, KIMI_ENDPOINT);
    assert.equal(call.env.ANTHROPIC_AUTH_TOKEN, KEY);
    for (const tier of MODEL_TIERS) assert.equal(call.env[tier], MODEL, tier);
    assert.ok(!('CLAUDE_CODE_OAUTH_TOKEN' in call.env), 'the subscription token reached Moonshot');
    assert.match(call.prompt, /PR #7: A change \[redacted\]/);
    assert.match(call.prompt, /\+export const a = 2;/);
    const result = JSON.parse(fs.readFileSync(path.join(s.dir, 'out', 'kimi_agentic-7', 'pr-7', 'result.json'), 'utf8'));
    assert.deepEqual([result.reviewer, result.harness, result.model, result.endpoint, result.billing, result.effort, result.methodologyVersion], ['kimi_agentic', 'agentic', MODEL, KIMI_ENDPOINT, 'platform key', 'high', METHODOLOGY_VERSION]);
    assert.equal(result.head, s.head);
    assert.deepEqual([result.costUsd, result.cliListCostUsd, result.pricedAt], [0.523, 1.45, 'flat']);
    assert.equal(result.changedRead, 1);
    assert.ok(!('alias' in result), 'no Claude alias: the model was sent as itself');
    const failed = s.run(1);
    assert.equal(failed.status, 1);
    assert.equal(failed.stderr.trim().split('\n').at(-1), 'claude-pr: no review ran (exit 1)');
    assert.match(failed.stderr, /Kimi's agentic review did not review/);
    const tail = JSON.parse(fs.readFileSync(path.join(s.dir, 'out', 'kimi_agentic-7', 'pr-7', 'result.json'), 'utf8')).stderrTail;
    assert.match(tail, /the stand-in saw \[redacted\]/);
    const files = s.written();
    assert.ok(files.some(([f]) => f.endsWith('events.jsonl')) && files.some(([f]) => f.endsWith('answer.md')) && files.some(([f]) => f.endsWith('prompt.txt')));
    for (const [file, text] of files) assert.ok(!text.includes(KEY), `the key is in ${file}`);
    for (const out of [ok.stdout, ok.stderr, failed.stdout, failed.stderr]) assert.ok(!out.includes(KEY), 'the key was printed');
    const none = s.run(0, { RT_KIMI_KEY_FILE: path.join(s.dir, 'none.json') });
    assert.equal(none.status, 1);
    assert.match(JSON.parse(fs.readFileSync(path.join(s.dir, 'out', 'kimi_agentic-7', 'pr-7', 'result.json'), 'utf8')).gate, /^FAIL \(not logged in: run kimi-login\)$/);
  } finally {
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});
