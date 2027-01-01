import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { localLine, promptFor, reviewLocal } from '../lib/local-review.mjs';
import { defaultEffort, PATHS, servedBy } from '../claude-pr.mjs';
import { readRates } from '../lib/deepseek.mjs';
import { METHODOLOGY_VERSION } from '../../lib/methodology.mjs';

const RUNNER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'claude-pr.mjs');
const TITLE = 'A rate change';
const FOCUS = 'the fallback when no rate is known';
const QUOTE = 'export const rate = latestRate ?? 0;';
const FINDING = ['### [P2] A missing rate falls back to 0', 'File: src/app.js:1', 'Quote:', '```', QUOTE, '```', 'Scenario: no rate -> every amount shows as 0.', 'Fix: return null.'].join('\n');
const made = [];
after(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const events = (root, usage = { input_tokens: 10, output_tokens: 5 }) =>
  [
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: path.join(root, 'src/app.js') } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: QUOTE }] } },
    { type: 'result', subtype: 'success', is_error: false, result: FINDING, num_turns: 2, total_cost_usd: 0.1, usage },
  ]
    .map((e) => JSON.stringify(e))
    .join('\n') + '\n';
const standIn = async () => ({ code: 0, signal: null, error: null, stdout: events(CASE.repo), stderr: '' });

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-review-789-'));
  made.push(dir);
  const repo = path.join(dir, 'repo');
  const bin = path.join(dir, 'bin');
  const seen = path.join(dir, 'seen.json');
  for (const d of [path.join(repo, 'src'), bin]) fs.mkdirSync(d, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'src/app.js'), 'export const rate = 1;\n');
  fs.writeFileSync(path.join(repo, 'AGENTS.md'), '# Rules\nNever review like this.\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'base');
  const base = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'remote', 'add', 'origin', repo);
  git(repo, 'checkout', '-q', '-b', 'feat/x');
  fs.writeFileSync(path.join(repo, 'src/app.js'), `${QUOTE}\n`);
  git(repo, 'commit', '-qam', 'change');
  const head = git(repo, 'rev-parse', 'HEAD');
  const view = { number: 7, title: TITLE, headRefOid: head, headRefName: 'a-branch', baseRefName: 'main', state: 'OPEN' };
  fs.writeFileSync(path.join(bin, 'gh'), `#!${process.execPath}\nprocess.stdout.write(${JSON.stringify(JSON.stringify(view))});\n`, { mode: 0o755 });
  const claude = `#!${process.execPath}
const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('0.0.0 (stand-in)'); process.exit(0); }
let prompt = '';
process.stdin.on('data', (d) => (prompt += d));
process.stdin.on('end', () => {
  fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ args, prompt, rules: fs.existsSync('AGENTS.md') }));
  process.stdout.write(${JSON.stringify(events('__ROOT__'))}.split('__ROOT__').join(JSON.stringify(process.cwd()).slice(1, -1)));
});
`;
  fs.writeFileSync(path.join(bin, 'claude'), claude, { mode: 0o755 });
  return { dir, repo, bin, seen, base, head };
}

const CASE = fixture();
const withEnv = async (vars, fn) => {
  const was = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(was)) if (v === undefined) delete process.env[k];
      else process.env[k] = v;
  }
};
const shape = (r) => ({ gate: r.gate, kept: r.kept, dropped: r.dropped, stray: r.stray, readable: r.readable, changedRead: r.changedRead, methodologyVersion: r.methodologyVersion });

// protects: arm B reviewing a different prompt or gate than the car's PR review, so the benchmark measures a copy
test('#789 the PR path and reviewLocal send the same prompt byte for byte and return the same findings', async () => {
  const env = { ...process.env, PATH: `${CASE.bin}${path.delimiter}${process.env.PATH}`, XDG_CACHE_HOME: path.join(CASE.dir, 'cache'), RT_QUALITY_OFF: '1' };
  delete env.RT_INBOX;
  const r = spawnSync(process.execPath, [RUNNER, '--pr', '7', '--focus', FOCUS, '--out', path.join(CASE.dir, 'out')], { cwd: CASE.repo, env, encoding: 'utf8', timeout: 60_000 });
  assert.equal(r.status, 0, r.stderr);
  const dir = path.join(CASE.dir, 'out', 'sonnet-7', 'pr-7');
  const prPrompt = fs.readFileSync(path.join(dir, 'prompt.txt'), 'utf8');
  assert.match(prPrompt, new RegExp(`PR #7: ${TITLE}\nFocus: ${FOCUS}`));
  assert.equal(JSON.parse(fs.readFileSync(CASE.seen, 'utf8')).prompt, prPrompt);
  const result = JSON.parse(fs.readFileSync(path.join(dir, 'result.json'), 'utf8'));
  const kept = {};
  const local = await reviewLocal({ cwd: CASE.repo, base: CASE.base, head: CASE.head, prLine: `PR #7: ${TITLE}`, focus: FOCUS, run: standIn, keep: (name, text) => (kept[name] = text) });
  assert.equal(local.prompt, prPrompt);
  assert.equal(kept['prompt.txt'], prPrompt);
  assert.deepEqual(shape(local), shape(result));
  assert.deepEqual(local.changedFiles, ['src/app.js']);
  assert.equal(local.kept.length, 1);
  assert.equal(local.methodologyVersion, METHODOLOGY_VERSION);
  assert.equal(git(CASE.repo, 'status', '--porcelain'), '');
});

// protects: a local review run with another model, effort or tool set than the settings give a car's
test("#789 reviewLocal with no run starts the settings' Sonnet, read-only, with the agents' rules hidden and put back", async () => {
  const local = await withEnv({ PATH: `${CASE.bin}${path.delimiter}${process.env.PATH}` }, () => reviewLocal({ cwd: CASE.repo, base: CASE.base, head: CASE.head }));
  const call = JSON.parse(fs.readFileSync(CASE.seen, 'utf8'));
  const flag = (name) => call.args[call.args.indexOf(name) + 1];
  assert.deepEqual([flag('--model'), flag('--effort'), flag('--tools')], [PATHS.sonnet.model, defaultEffort('sonnet'), 'Read,Grep,Glob']);
  assert.deepEqual([local.model, local.effort, local.reviewer, local.round], [PATHS.sonnet.model, defaultEffort('sonnet'), 'sonnet', 1]);
  assert.equal(call.rules, false, 'AGENTS.md was readable during the review');
  assert.ok(fs.existsSync(path.join(CASE.repo, 'AGENTS.md')));
  assert.equal(call.prompt, promptFor({ cwd: CASE.repo, base: CASE.base, head: CASE.head, prLine: localLine(CASE.base, CASE.head) }).prompt);
  assert.equal(local.kept.length, 1);
});

// protects: a review of files the diff does not hold, or a round the ladder forbids
test('#789 reviewLocal refuses a dirty checkout, an unknown reviewer and a round the ladder forbids', async () => {
  const at = { cwd: CASE.repo, base: CASE.base, head: CASE.head, run: standIn };
  fs.writeFileSync(path.join(CASE.repo, 'stray.js'), 'x\n');
  try {
    await assert.rejects(reviewLocal(at), /uncommitted changes/);
  } finally {
    fs.rmSync(path.join(CASE.repo, 'stray.js'));
  }
  await assert.rejects(reviewLocal({ ...at, head: CASE.base }), /not at/);
  await assert.rejects(reviewLocal({ ...at, reviewer: 'codex' }), /, gemini, not codex$/);
  for (const reviewer of ['gemini', 'deepseek', 'kimi']) await assert.rejects(reviewLocal({ ...at, reviewer, round: 2 }), /does not review round 2/);
  await assert.rejects(reviewLocal({ ...at, round: 4 }), /round 4/);
  assert.equal((await reviewLocal({ ...at, round: 2 })).round, 2);
});

// protects: a review stopped by a signal leaving the caller's checkout without its agents' rules
test('#789 a reviewLocal stopped mid-run puts the hidden files back', async () => {
  const lib = new URL('../lib/local-review.mjs', import.meta.url).href;
  const script = `import { reviewLocal } from ${JSON.stringify(lib)};
setInterval(() => {}, 1000);
await reviewLocal({ cwd: ${JSON.stringify(CASE.repo)}, base: ${JSON.stringify(CASE.base)}, head: ${JSON.stringify(CASE.head)}, run: () => { console.log('running'); return new Promise(() => {}); } });`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((resolve) => child.stdout.on('data', (d) => String(d).includes('running') && resolve()));
  assert.equal(fs.existsSync(path.join(CASE.repo, 'AGENTS.md')), false, 'hidden during the run');
  const ended = new Promise((resolve) => child.on('exit', (code, signal) => resolve(signal)));
  child.kill('SIGTERM');
  assert.equal(await ended, 'SIGTERM');
  assert.equal(git(CASE.repo, 'status', '--porcelain'), '');
});

// protects: Gemini reachable for arm B only through a second copy of its job
test('#789 Gemini reviews a local diff through its own job, with the same prompt and the stamp', async () => {
  const bin = path.join(CASE.dir, 'gemini-bin');
  fs.mkdirSync(bin);
  const stream = [
    { type: 'tool_use', tool_id: 'r', tool_name: 'read_file', parameters: { file_path: 'src/app.js' } },
    { type: 'tool_result', tool_id: 'r', status: 'success' },
    { type: 'message', role: 'assistant', content: FINDING, delta: true },
    { type: 'result', status: 'success', stats: { total_tokens: 30, input_tokens: 10, input: 10, cached: 0 } },
  ];
  const json = stream.map((e) => JSON.stringify(e)).join('\n') + '\n';
  fs.writeFileSync(path.join(bin, 'gemini'), `#!${process.execPath}\nif (process.argv.includes('--version')) { console.log('0.62.0'); process.exit(0); }\nprocess.stdin.resume(); process.stdin.on('end', () => process.stdout.write(${JSON.stringify(json)}));\n`, { mode: 0o755 });
  const local = await withEnv({ PATH: `${bin}${path.delimiter}${process.env.PATH}`, GOOGLE_CLOUD_PROJECT: 'rt-test-789' }, () => reviewLocal({ cwd: CASE.repo, base: CASE.base, head: CASE.head, reviewer: 'gemini', focus: FOCUS }));
  assert.equal(local.gate, 'PASS', local.summary?.stderrTail);
  assert.deepEqual([local.reviewer, local.kept.length, local.changedRead, local.readable, local.methodologyVersion], ['gemini', 1, 1, 1, METHODOLOGY_VERSION]);
  const sonnet = await reviewLocal({ cwd: CASE.repo, base: CASE.base, head: CASE.head, focus: FOCUS, run: standIn });
  assert.equal(local.prompt, sonnet.prompt);
  assert.equal(git(CASE.repo, 'status', '--porcelain'), '');
});

// protects: arm B's $ per resolved task taking DeepSeek's or Kimi's run at the CLI's Anthropic list price, or an unpriced run as $0
test('#864 reviewLocal prices DeepSeek and Kimi from the rates file, never the CLI figure, and an unpriceable run as null', async () => {
  const file = path.join(CASE.dir, 'rates.json');
  const rate = { input_cache_hit: 0.1, input: 1, output: 2 };
  fs.writeFileSync(file, JSON.stringify({ models: { [servedBy(PATHS.deepseek.model)]: rate, [PATHS.kimi.model]: rate } }));
  const million = async () => ({ code: 0, signal: null, error: null, stdout: events(CASE.repo, { input_tokens: 1e6, output_tokens: 1e6 }), stderr: '' });
  const at = { cwd: CASE.repo, base: CASE.base, head: CASE.head, run: million };
  for (const reviewer of ['deepseek', 'kimi']) {
    const priced = await reviewLocal({ ...at, reviewer, rates: readRates(file) });
    assert.deepEqual([priced.costUsd, priced.cliListCostUsd, priced.pricedAt], [3, 0.1, 'flat'], reviewer);
    const half = { models: { [servedBy(PATHS.deepseek.model)]: { input: 1 }, [PATHS.kimi.model]: { input: 1 } } };
    const unpriced = await reviewLocal({ ...at, reviewer, rates: half });
    assert.deepEqual([unpriced.costUsd, unpriced.cliListCostUsd], [null, 0.1], reviewer);
  }
  assert.equal((await reviewLocal({ ...at })).costUsd, 0.1, "Sonnet keeps the CLI's figure");
});

// protects: arm B's record of a DeepSeek review naming the Claude alias it was sent as, not the model that served it
test('[1828-9896db] a DeepSeek review through reviewLocal names the served model and keeps the alias apart, as claude-pr.mjs does', async () => {
  const at = { cwd: CASE.repo, base: CASE.base, head: CASE.head, run: standIn, rates: null };
  const deepseek = await reviewLocal({ ...at, reviewer: 'deepseek', model: 'claude-opus-4-7' });
  assert.deepEqual([deepseek.model, deepseek.alias], ['deepseek-v4-pro', 'claude-opus-4-7']);
  assert.deepEqual([(await reviewLocal({ ...at, reviewer: 'deepseek', model: 'claude-sonnet-4-6' })).model, (await reviewLocal({ ...at, reviewer: 'deepseek' })).model], ['deepseek-flash', null]);
  for (const reviewer of ['sonnet', 'kimi']) {
    const r = await reviewLocal({ ...at, reviewer, model: PATHS[reviewer].model });
    assert.deepEqual([r.model, r.alias], [PATHS[reviewer].model, undefined], reviewer);
  }
});
