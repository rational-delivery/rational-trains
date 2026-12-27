import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { childEnv, checkEnv, deepseekModel, DEEPSEEK_ENDPOINT, DEEPSEEK_TIMEOUT_SECONDS, noReview, PATHS, priceAgentic, readClaudeEvents, runClaude, servedBy, SONNET_TIMEOUT_SECONDS } from '../claude-pr.mjs';
import { runMain } from '../../lib/main.mjs';
import { leftOut } from '../lib/ladder.mjs';
import { findItem } from '../known-issue.mjs';
import { applyVerdicts, buildCar, findingsOf, knownOf, noReviewNote, parseVerdict, postedData, readyToDeploy, renderCar } from '../car-report.mjs';
import { eventRow, findingRows, HARNESS, harnessOf, idParts, REVIEWER_KEYS, reviewRunRows } from '../../quality/reviews.mjs';
import { OLD_CACHES } from '../../lib/files.mjs';

// Built at run time: written out whole, a key-shaped literal is what rational-trains/ci/lib.sh's upload scan refuses.
const KEY = ['sk', `${'fake'.repeat(8)}1020`].join('-');
const OAUTH = ['sk-ant-oat01', 'x'.repeat(40)].join('-');
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

const PARENT = {
  PATH: '/usr/bin:/bin',
  HOME: '/home/operator',
  USER: 'operator',
  LOGNAME: 'operator',
  LANG: 'C.UTF-8',
  TERM: 'xterm',
  TMPDIR: '/tmp',
  CLAUDE_CONFIG_DIR: '/home/operator/.claude',
  XDG_CONFIG_HOME: '/home/operator/.config',
  CLAUDE_CODE_OAUTH_TOKEN: OAUTH,
  ANTHROPIC_BASE_URL: 'https://proxy.example.invalid',
  ANTHROPIC_AUTH_TOKEN: 'a-token-from-the-shell',
  ANTHROPIC_API_KEY: 'an-api-key-from-the-shell',
  ANTHROPIC_MODEL: 'claude-haiku-4-5',
  CLAUDE_CODE_USE_BEDROCK: '1',
  GITHUB_TOKEN: 'a-github-token',
};

test('each path builds its own environment, and the two never share a credential', () => {
  const home = '/tmp/deepseek-agentic-fresh';
  const deepseek = childEnv('deepseek', PARENT, { key: KEY, home });
  assert.equal(deepseek.ANTHROPIC_BASE_URL, DEEPSEEK_ENDPOINT);
  assert.equal(DEEPSEEK_ENDPOINT, 'https://api.deepseek.com/anthropic');
  assert.equal(deepseek.ANTHROPIC_AUTH_TOKEN, KEY);
  for (const never of ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL', 'CLAUDE_CODE_USE_BEDROCK', 'XDG_CONFIG_HOME', 'GITHUB_TOKEN']) assert.ok(!(never in deepseek), `DeepSeek's child has ${never}`);
  assert.equal(deepseek.HOME, home);
  assert.equal(deepseek.CLAUDE_CONFIG_DIR, path.join(home, '.claude'));
  assert.ok(!Object.values(deepseek).includes(OAUTH), 'the OAuth token under any name');
  assert.ok(!Object.values(deepseek).some((v) => String(v).startsWith('/home/operator')), "nothing of the operator's home");
  assert.equal(deepseek.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, '1');

  const sonnet = childEnv('sonnet', PARENT);
  assert.equal(sonnet.CLAUDE_CODE_OAUTH_TOKEN, OAUTH);
  for (const never of ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL', 'CLAUDE_CODE_USE_BEDROCK', 'GITHUB_TOKEN']) assert.ok(!(never in sonnet), `Sonnet's child has ${never}`);
  assert.deepEqual(Object.keys(sonnet).sort(), ['CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CONFIG_DIR', 'HOME', 'LANG', 'LOGNAME', 'PATH', 'TERM', 'TMPDIR', 'USER', 'XDG_CONFIG_HOME']);

  for (const name of ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_API_KEY', 'CLAUDE_CONFIG_DIR', 'HOME']) {
    assert.ok(!(name in sonnet && name in deepseek && sonnet[name] === deepseek[name]), `${name} is the same in both`);
  }
  assert.throws(() => childEnv('deepseek', PARENT, { home }), /key/);
  assert.throws(() => childEnv('deepseek', PARENT, { key: KEY }), /home/);
  assert.throws(() => childEnv('gemini', PARENT), /no such reviewer/);
});

test('the spawn refuses an environment that mixes the two providers', () => {
  const home = '/tmp/deepseek-agentic-fresh';
  assert.doesNotThrow(() => checkEnv('deepseek', childEnv('deepseek', PARENT, { key: KEY, home })));
  assert.doesNotThrow(() => checkEnv('sonnet', childEnv('sonnet', PARENT)));
  assert.throws(() => checkEnv('deepseek', { ...childEnv('deepseek', PARENT, { key: KEY, home }), CLAUDE_CODE_OAUTH_TOKEN: OAUTH }), /CLAUDE_CODE_OAUTH_TOKEN/);
  assert.throws(() => checkEnv('deepseek', { ...childEnv('deepseek', PARENT, { key: KEY, home }), ANTHROPIC_API_KEY: 'x' }), /ANTHROPIC_API_KEY/);
  assert.throws(() => checkEnv('deepseek', { ...childEnv('deepseek', PARENT, { key: KEY, home }), ANTHROPIC_BASE_URL: 'https://api.anthropic.com' }), /ANTHROPIC_BASE_URL/);
  assert.throws(() => checkEnv('deepseek', { ...childEnv('deepseek', PARENT, { key: KEY, home }), CLAUDE_CONFIG_DIR: '/home/operator/.claude' }), /CLAUDE_CONFIG_DIR/);
  assert.throws(() => checkEnv('sonnet', { ...childEnv('sonnet', PARENT), ANTHROPIC_BASE_URL: DEEPSEEK_ENDPOINT }), /ANTHROPIC_BASE_URL/);
  assert.throws(() => checkEnv('sonnet', { ...childEnv('sonnet', PARENT), ANTHROPIC_AUTH_TOKEN: KEY }), /ANTHROPIC_AUTH_TOKEN/);
  assert.throws(() => checkEnv('sonnet', { ...childEnv('sonnet', PARENT), CLAUDE_CODE_USE_VERTEX: '1' }), /CLAUDE_CODE_USE_VERTEX/);
});

test('the child runs with that environment and nothing else', async () => {
  const dir = tmp('deepseek-agentic-env-');
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  const dump = path.join(dir, 'env.json');
  fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nexec "${process.execPath}" -e 'require("fs").writeFileSync(${JSON.stringify(dump)}, JSON.stringify(process.env)); process.stdin.resume(); process.stdin.on("end", () => process.stdout.write("{}\\n"))'\n`, { mode: 0o755 });
  const home = path.join(dir, 'home');
  fs.mkdirSync(home);
  const before = process.env.CLAUDE_CODE_OAUTH_TOKEN;
  process.env.CLAUDE_CODE_OAUTH_TOKEN = OAUTH;
  try {
    const env = childEnv('deepseek', { ...PARENT, PATH: `${bin}:/usr/bin:/bin` }, { key: KEY, home });
    const run = await runClaude('a prompt', { reviewer: 'deepseek', cwd: dir, args: ['-p'], env, timeoutMs: 20_000 });
    assert.equal(run.code, 0, run.stderr);
    const seen = JSON.parse(fs.readFileSync(dump, 'utf8'));
    assert.equal(seen.ANTHROPIC_BASE_URL, DEEPSEEK_ENDPOINT);
    assert.equal(seen.ANTHROPIC_AUTH_TOKEN, KEY);
    assert.ok(!('CLAUDE_CODE_OAUTH_TOKEN' in seen), "the parent process's token reached the child");
    assert.ok(!('GITHUB_TOKEN' in seen));
    // Only what was built (a shell may add PWD, SHLVL and _ of its own).
    for (const name of Object.keys(seen)) assert.ok(name in env || ['PWD', 'SHLVL', '_', 'OLDPWD'].includes(name), `the child saw ${name}`);
    await assert.rejects(runClaude('a prompt', { reviewer: 'deepseek', cwd: dir, args: ['-p'], env: { ...env, CLAUDE_CODE_OAUTH_TOKEN: OAUTH }, timeoutMs: 20_000 }), /CLAUDE_CODE_OAUTH_TOKEN/);
  } finally {
    if (before === undefined) delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
    else process.env.CLAUDE_CODE_OAUTH_TOKEN = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const RATES = {
  read: '2026-10-13',
  source: 'test',
  peak: { days: [1, 2, 3, 4, 5], utc: [['01:00', '04:00'], ['06:00', '10:00']] },
  models: {
    'deepseek-v4-pro': { input_off_peak: 0.66, input_cache_hit_off_peak: 0.022, output_off_peak: 1.98, input_peak: 1.32, input_cache_hit_peak: 0.044, output_peak: 3.96 },
    'deepseek-flash': { input_off_peak: 0.15, input_cache_hit_off_peak: 0.003, output_off_peak: 0.6, input_peak: 0.3, input_cache_hit_peak: 0.006, output_peak: 1.2 },
  },
};
/** The spike's own result event: the CLI said $0.883, at Anthropic's list price for the alias. */
const SPIKE = {
  type: 'result',
  subtype: 'success',
  is_error: false,
  result: 'No findings.',
  num_turns: 11,
  total_cost_usd: 0.8830136,
  usage: { input_tokens: 108_014, cache_creation_input_tokens: 0, cache_read_input_tokens: 293_888, output_tokens: 19_609 },
  modelUsage: { 'claude-opus-5-5': { inputTokens: 108_014, outputTokens: 19_609, cacheReadInputTokens: 293_888, cacheCreationInputTokens: 0, costUSD: 0.8830136, provider: 'firstParty', costBasis: 'list' } },
};
const OFF_PEAK = '2026-10-15T00:35:00Z';
const PEAK = '2026-10-15T02:30:00Z';
const ALIAS = 'claude-opus-5-5';

test("a DeepSeek run is priced from the operator's rates file or the catalog, never from the CLI", () => {
  const ev = readClaudeEvents(JSON.stringify(SPIKE), '/tmp/checkout');
  assert.equal(ev.costUsd, 0.883, "the CLI's own figure, as it reads");
  assert.deepEqual(ev.byModel, [{ alias: ALIAS, input: 401_902, cached: 293_888, cacheWrite: 0, output: 19_609 }]);
  // Thursday 00:35 UTC: off-peak. (293,888 x 0.022 + 108,014 x 0.66 + 19,609 x 1.98) / 1e6.
  const off = priceAgentic(ev, { rates: RATES, at: OFF_PEAK, alias: ALIAS });
  assert.deepEqual(off, { costUsd: 0.117, pricedAt: 'off-peak', costNote: null, rates: { read: '2026-10-13', source: 'test' } });
  assert.notEqual(off.costUsd, ev.costUsd);
  // The same run started at 02:30 UTC on a weekday: peak, twice the price.
  const peak = priceAgentic(ev, { rates: RATES, at: PEAK, alias: ALIAS });
  assert.deepEqual([peak.costUsd, peak.pricedAt], [0.233, 'peak']);
  const side = { 'claude-haiku-4-5': { inputTokens: 1_000_000, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } };
  const two = readClaudeEvents(JSON.stringify({ ...SPIKE, modelUsage: { ...SPIKE.modelUsage, ...side } }), '/tmp/checkout');
  assert.equal(priceAgentic(two, { rates: RATES, at: OFF_PEAK, alias: ALIAS }).costUsd, 0.267, '$0.117 + 1M flash input at $0.15');
  const unlisted = (/** @type {string} */ alias) => (alias === ALIAS ? 'deepseek-v4-pro' : 'deepseek-v9');
  assert.deepEqual(priceAgentic(two, { rates: RATES, at: OFF_PEAK, alias: ALIAS, served: unlisted }), { costUsd: null, pricedAt: null, costNote: 'no rate for deepseek-v9 (no entry in quality/rates/catalog.json; ~/.config/deepseek-rates.json does not name it)', rates: { read: '2026-10-13', source: 'test' } });
  const shipped = priceAgentic(ev, { rates: null, at: OFF_PEAK, alias: ALIAS });
  assert.deepEqual([shipped.costUsd, shipped.rates?.source], [0.117, 'https://api-docs.deepseek.com/quick_start/pricing'], 'with no file of the operator, the catalog');
  assert.equal(priceAgentic(ev, { rates: { models: RATES.models }, at: OFF_PEAK, alias: ALIAS }).costNote, 'the rates cannot price this run', 'peak and off-peak prices with no window');
  assert.equal(priceAgentic(readClaudeEvents('', '/tmp/checkout'), { rates: RATES, at: OFF_PEAK, alias: ALIAS }).costNote, 'no usage reported');
  const bare = { ...SPIKE };
  delete bare.modelUsage;
  assert.equal(priceAgentic(readClaudeEvents(JSON.stringify(bare), '/tmp/checkout'), { rates: RATES, at: OFF_PEAK, alias: ALIAS }).costUsd, 0.117);
});

test('the model DeepSeek serves is the one the record names', () => {
  assert.equal(servedBy('claude-opus-5-5'), 'deepseek-v4-pro');
  assert.equal(servedBy('claude-sonnet-5-5'), 'deepseek-flash');
  assert.equal(servedBy('claude-haiku-4-5'), 'deepseek-flash');
  assert.equal(servedBy('something-else'), 'deepseek-flash');
  assert.equal(deepseekModel('claude-opus-5-5'), 'deepseek-v4-pro');
  for (const bad of ['deepseek-v4-pro', 'gpt-6-sol', '', null, 'claude-opus 5']) assert.throws(() => deepseekModel(bad), /a Claude name its endpoint maps/);
  assert.deepEqual(PATHS.sonnet, { key: 'sonnet', model: 'claude-sonnet-5-6', billing: 'subscription' });
  assert.deepEqual(PATHS.deepseek, { key: 'deepseek_agentic', model: 'claude-opus-5-5', billing: 'platform key' });
  // Sonnet's timeout as before; DeepSeek's an hour: its first car run was killed at 30 minutes, still reading.
  assert.deepEqual([SONNET_TIMEOUT_SECONDS, DEEPSEEK_TIMEOUT_SECONDS], [1800, 3600]);
});

test('a DeepSeek run that did not review ends with "no review ran (exit 1)"', async () => {
  for (const gate of ['FAIL (exit 1, result: error_during_execution (API 429), empty answer)', 'FAIL (exit 1, empty answer)', 'FAIL (read none of the 3 changed files)', 'FAIL (could not run claude: ENOENT)']) {
    assert.match(noReview('deepseek', { gate }), /did not review/, gate);
    assert.equal(noReview('sonnet', { gate }), null, `Sonnet's ${gate} is read from its result, as before`);
  }
  for (const gate of ['PASS', 'PASS (no findings)', 'FAIL (1 critical finding)']) assert.equal(noReview('deepseek', { gate }), null, gate);
  const lines = [];
  let code = null;
  const main = () => {
    const why = noReview('deepseek', { gate: 'FAIL (exit 1, empty answer)' });
    if (why) throw new Error(why);
  };
  await runMain('claude-pr', main, { exit: (c) => (code = c), write: (s) => lines.push(...s.trim().split('\n')) });
  assert.equal(code, 1);
  assert.equal(lines.at(-1), 'claude-pr: no review ran (exit 1)');
  const limited = readClaudeEvents(JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, api_error_status: 429 }), '/tmp/checkout');
  assert.equal(limited.error, 'error_during_execution (API 429)');
});

const HEAD = 'abc1234def5678abc1234def5678abc1234def56';
const TESTS = { commit: 'abc1234', run: 'x_abc1234_ff', verdict: 'PASSED', tests: { passed: 10, total: 10 }, files: { failed: 0, total: 2 }, lint: { errors: 0, warnings: 0 }, seconds: 90, wallSeconds: 200, costUsd: 0.2, report: null };
const SONNET = { kind: 'claude-review', reviewer: 'sonnet', harness: 'agentic', model: 'claude-sonnet-5-5', head: HEAD, gate: 'PASS', kept: [{ severity: 'P2', title: 'a sonnet one', where: 'tools/x.mjs:40' }], dropped: [], stray: [], knownIssues: [], changedRead: 2, readable: 2, seconds: 120, costUsd: 0.4 };
const GEMINI = { head: HEAD, gate: 'PASS (no findings)', kept: [], dropped: [], stray: [], changedRead: 2, diffFiles: 2, seconds: 400, costUsd: 0.9 };
const TOOLLESS = { kind: 'deepseek-review', model: 'deepseek-v4-pro', effort: 'high', head: HEAD, gate: 'PASS', kept: [{ severity: 'P2', title: 'a toolless one', where: 'tools/y.mjs:3' }], dropped: [], stray: [], knownIssues: [], changedRead: 2, readable: 2, seconds: 300, costUsd: 0.136, billing: 'platform key' };
const AGENTIC = {
  kind: 'claude-review',
  reviewer: 'deepseek_agentic',
  harness: 'agentic',
  model: 'deepseek-v4-pro',
  alias: 'claude-opus-5-5',
  endpoint: DEEPSEEK_ENDPOINT,
  effort: 'high',
  head: HEAD,
  gate: 'FAIL (1 critical finding)',
  kept: [{ severity: 'P1', title: 'an agentic one', where: 'tools/x.mjs:44' }, { severity: 'P2', title: 'the toolless one again', where: 'tools/y.mjs:5' }],
  dropped: [{ severity: 'P1', title: 'cannot check', cited: 'z.js', verdict: 'dropped: no quote' }],
  stray: [],
  knownIssues: ['tools/y.mjs:9 a small thing'],
  changedRead: 2,
  readable: 2,
  usage: { input: 401_902, cached: 293_888, cacheWrite: 0, output: 19_609 },
  costUsd: 0.117,
  cliListCostUsd: 0.883,
  pricedAt: 'off-peak',
  billing: 'platform key',
  seconds: 160,
};

test('the agentic DeepSeek review is a column of its own, saying its harness and its model', () => {
  assert.deepEqual(parseVerdict('A1=real:fixed'), ['A1', { verdict: 'real', note: 'fixed' }]);
  assert.deepEqual(parseVerdict('AD1=unchecked')[0], 'AD1');
  assert.deepEqual(parseVerdict('AK1=false:no')[0], 'AK1');
  assert.deepEqual(parseVerdict('R1A2=false')[0], 'R1A2');
  const results = { sonnet: SONNET, gemini: GEMINI, deepseek: TOOLLESS, deepseek_agentic: AGENTIC };
  const rows = findingsOf(results);
  assert.deepEqual(rows.map((r) => r.id), ['S1', 'D1', 'A1', 'A2', 'AD1']);
  assert.deepEqual(rows.find((r) => r.id === 'A1').also, ['S1']);
  assert.deepEqual(rows.find((r) => r.id === 'A2').also, ['D1'], 'the same place as the toolless harness');
  const known = knownOf(results);
  assert.deepEqual(known.map((k) => k.id), ['AK1']);
  applyVerdicts(rows, {}, [parseVerdict('S1=real:fixed'), parseVerdict('D1=real:fixed'), parseVerdict('A1=real:fixed'), parseVerdict('A2=real:fixed'), parseVerdict('AD1=unchecked:from the diff')]);
  const body = renderCar({ pr: 1020, head: HEAD, tests: TESTS, ...results, rows, known, version: null });
  assert.match(body, /^\| \| Sonnet 5\.6 \| Gemini \| DeepSeek V4 Pro \(high\) \| DeepSeek V4 Pro, agentic \(high\) \|$/m);
  assert.match(body, /^\| model \| ` claude-sonnet-5-5 ` \| – \| ` deepseek-v4-pro ` \| ` deepseek-v4-pro ` \(sent as ` claude-opus-5-5 `\) \|$/m);
  assert.match(body, /\| cost \| \$0\.40 \(subscription\) \| \$0\.90 \(credits\) \| \$0\.14 \(platform key\) \| \$0\.12 \(platform key\) \|/);
  assert.doesNotMatch(body, /0\.88/, "the CLI's list price is nowhere in the report");
  assert.match(body, /\| A2 = D1 \| DeepSeek agentic \| P2 \|/);
  assert.match(body, /\| AK1 \| 1 \/ 3 \| DeepSeek agentic \|/);
  assert.match(body, /DeepSeek, toolless, has no tools at all/);
  assert.match(body, /DeepSeek agentic is the same model with Sonnet's harness, Read, Grep and Glob and no shell, through DeepSeek's Anthropic-format endpoint, and never blocks the merge either \(on trial, #1020\)/);
  const data = postedData(body);
  assert.deepEqual(data.reviewers, ['sonnet', 'gemini', 'deepseek', 'deepseek_agentic']);
  assert.deepEqual([data.deepseek_agentic.kept, data.deepseek_agentic.real, data.deepseek_agentic.costUsd, data.deepseek_agentic.harness, data.deepseek_agentic.alias], [2, 2, 0.117, 'agentic', 'claude-opus-5-5']);
  assert.deepEqual([data.deepseek.harness, data.sonnet.harness, data.gemini.harness], ['toolless', 'agentic', 'agentic']);
  assert.equal(readyToDeploy({ rounds: [{ head: HEAD, deepseek_agentic: { ran: true, gate: 'PASS' }, findings: [] }], testsPassed: true, head: HEAD }), false);
  const failed = { ...AGENTIC, gate: 'FAIL (exit 1, result: error_during_execution (API 429), empty answer)', kept: [], dropped: [], knownIssues: [], costUsd: null, usage: null };
  const fRows = findingsOf({ sonnet: SONNET, deepseek_agentic: failed });
  applyVerdicts(fRows, {}, [parseVerdict('S1=false:not so')]);
  const fBody = renderCar({ pr: 1020, head: HEAD, tests: TESTS, sonnet: SONNET, gemini: GEMINI, deepseek_agentic: failed, rows: fRows, version: null });
  assert.ok(fBody.includes('` FAIL (exit 1, result: error_during_execution (API 429), empty answer) `'));
  const round = { head: HEAD, ...Object.fromEntries(['sonnet', 'gemini', 'deepseek_agentic'].map((k) => [k, postedData(fBody)[k]])), findings: fRows };
  assert.equal(readyToDeploy({ rounds: [round], testsPassed: true, head: HEAD }), true);
  assert.equal(noReviewNote({ sonnet: { ran: true, gate: 'FAIL (exit 1)' }, deepseek_agentic: { ran: true, gate: 'FAIL (empty answer)' } }, 1), 'no review happened on this commit: run Sonnet again, once (the same round)');
  assert.doesNotMatch(renderCar({ pr: 1021, head: HEAD, tests: TESTS, sonnet: SONNET, gemini: GEMINI, rows: findingsOf({ sonnet: SONNET, gemini: GEMINI }), version: null }), /DeepSeek/);
});

test('an agentic run still out reads as running, and round 2 is not its', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'car-report-1020-'));
  const before = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = dir;
  try {
    const reviews = path.join(dir, OLD_CACHES.reviews);
    fs.mkdirSync(reviews, { recursive: true });
    const at = '2026-10-15T03:00:00.000Z';
    fs.writeFileSync(path.join(reviews, 'deepseek_agentic-1020.start.json'), JSON.stringify({ head: HEAD, startedAt: '2026-10-15T02:58:00.000Z', timeoutSeconds: 1800, pid: 1 }));
    const none = path.join(dir, 'none.json');
    fs.writeFileSync(path.join(dir, 's.json'), JSON.stringify(SONNET));
    const before1707 = { keys: ['sonnet', 'gemini', 'deepseek_agentic'], level: 'system', error: null, due: ['gemini', 'deepseek_agentic'] };
    const car = buildCar({ pr: 1020, view: { headRefName: 'feat/1020-x', headRefOid: HEAD }, a: { sonnet: path.join(dir, 's.json'), gemini: none, codex: none, deepseek: none, tests: none }, at, car: before1707 });
    assert.match(car.body, /^\| gate \| ` PASS ` \| not started \| running \(not blocking\) \|$/m);
    fs.mkdirSync(path.join(reviews, 'deepseek_agentic-1020', 'pr-1020'), { recursive: true });
    fs.writeFileSync(path.join(reviews, 'deepseek_agentic-1020', 'pr-1020', 'result.json'), JSON.stringify(AGENTIC));
    const landed = buildCar({ pr: 1020, view: { headRefName: 'feat/1020-x', headRefOid: HEAD }, a: { sonnet: path.join(dir, 's.json'), gemini: none, codex: none, deepseek: none, tests: none }, at, car: before1707 });
    assert.match(landed.body, /^\| gate \| ` PASS ` \| not started \| ` FAIL \(1 critical finding\) ` \|$/m);
    assert.deepEqual(landed.rows.map((r) => r.id), ['S1', 'A1', 'A2', 'AD1']);
  } finally {
    if (before === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const stats = { ran: true, gate: 'PASS', kept: 0, real: 0, false: 0, design: 0, pending: 0, realCritical: 0, both: 0, seconds: 60, costUsd: 0.1 };
  const r1 = { head: '1'.repeat(40), sonnet: stats, gemini: stats, deepseek: stats, deepseek_agentic: stats };
  const body = renderCar({ pr: 1020, head: HEAD, tests: TESTS, sonnet: SONNET, rows: findingsOf({ sonnet: SONNET }), version: null, earlier: [r1] });
  assert.match(body, /^\| gate \| ` PASS ` \| not run \(round 1 only\) \| not run \(round 1 only\) \| not run \(round 1 only\) \|$/m);
  assert.match(body, /^_Gemini, DeepSeek and DeepSeek agentic review round 1 only \(#774, #847, #1020\): rounds 2 and 3 are Sonnet's alone, so nothing is missing here\._$/m);
  assert.deepEqual([1, 2, 3].map((n) => leftOut('deepseek_agentic', n)), [false, true, true]);
});

test('review_runs says which harness ran', async () => {
  const stats = (o) => ({ ran: true, gate: 'PASS', kept: 1, real: 1, false: 0, design: 0, pending: 0, realCritical: 0, both: 1, seconds: 100, ...o });
  const round = {
    head: HEAD,
    sonnet: stats({ model: 'claude-sonnet-5-5', harness: 'agentic', costUsd: 0.4 }),
    deepseek: stats({ model: 'deepseek-v4-pro', costUsd: 0.136 }),
    deepseek_agentic: stats({ model: 'deepseek-v4-pro', harness: 'agentic', costUsd: 0.117 }),
    findings: [
      { id: 'D1', model: 'DeepSeek', kind: 'kept', severity: 'P2', title: 't', where: 'a.js:1', verdict: 'real', also: ['A1'] },
      { id: 'A1', model: 'DeepSeek agentic', kind: 'kept', severity: 'P2', title: 't', where: 'a.js:2', verdict: 'real', also: ['D1'] },
    ],
  };
  const runs = reviewRunRows({ pr: 1020, rounds: [round] });
  assert.deepEqual(runs.map((r) => [r.reviewer, r.harness, r.billing, r.model, r.cost_usd]), [
    ['sonnet', 'agentic', 'subscription', 'claude-sonnet-5-5', '0.400'],
    ['deepseek', 'toolless', 'platform key', 'deepseek-v4-pro', '0.136'],
    ['deepseek_agentic', 'agentic', 'platform key', 'deepseek-v4-pro', '0.117'],
  ]);
  assert.equal(reviewRunRows({ pr: 1, rounds: [{ head: HEAD, deepseek: stats({ harness: 'magic' }) }] })[0].harness, 'toolless');
  assert.deepEqual(REVIEWER_KEYS, ['sonnet', 'codex', 'gemini', 'deepseek', 'deepseek_agentic', 'gemini_toolless', 'kimi_agentic', 'claude']);
  assert.deepEqual(HARNESS, { sonnet: 'agentic', codex: 'agentic', gemini: 'agentic', deepseek: 'toolless', deepseek_agentic: 'agentic', gemini_toolless: 'toolless', kimi_agentic: 'agentic', claude: 'agentic' });
  assert.equal(harnessOf('deepseek', undefined), 'toolless');
  const findings = findingRows({ pr: 1020, rounds: [round] });
  assert.deepEqual(findings.map((f) => [f.finding_id, f.reviewer, f.overlap_ids]), [['D1', 'deepseek', ['A1']], ['A1', 'deepseek_agentic', ['D1']]]);
  assert.deepEqual(idParts('R1AD2'), { reviewer: 'deepseek_agentic', kind: 'dropped' });
  const late = findItem('R1AK1', { rounds: [{ head: HEAD, findings: [], known: [] }], store: { R1AK1: { title: 'a nit', where: 'a.js:3', verdict: 'real', head: HEAD } } });
  assert.deepEqual([late.model, late.kind, late.severity], ['DeepSeek agentic', 'known', 'P3']);
  const ev = eventRow({ id: 'x', stage: 'review_landed', ts: '2026-10-15T00:00:00Z', pr: 1020, reviewer: 'deepseek_agentic', head: HEAD, source: 'claude-pr' });
  assert.equal(ev.reviewer, 'deepseek_agentic');
  const { trainRun, trainRows } = await import('../../quality/train-reviews.mjs');
  const merge = '2967a34d31733acd8073d902688b76b99a635db2';
  const codexRun = trainRun({ reviewer: 'codex', source: 'codex-train', runAt: '2026-10-15T00:00:00Z', results: [{ pr: 9, merge, gate: 'PASS', kept: [], dropped: [], stray: [] }] });
  const agenticRun = trainRun({ reviewer: 'deepseek_agentic', source: 'deepseek-train', runAt: '2026-10-15T01:00:00Z', results: [{ pr: 9, merge, gate: 'PASS', harness: 'agentic', kept: [{ severity: 'P2', title: 't', where: 'a.js:1' }], dropped: [], stray: [] }] });
  assert.deepEqual(agenticRun.findings.map((f) => f.id), ['A1']);
  const rows = trainRows({ train: 988, runs: [codexRun, agenticRun] }).review_runs;
  assert.deepEqual(rows.map((r) => [r.reviewer, r.harness]), [['codex', 'agentic'], ['deepseek_agentic', 'agentic']]);
});

test("review_runs' schema has the harness column", () => {
  const schema = JSON.parse(fs.readFileSync(new URL('../../quality/schema/review_runs.json', import.meta.url), 'utf8'));
  const col = schema.find((c) => c.name === 'harness');
  assert.deepEqual([col?.type, col?.mode], ['STRING', 'NULLABLE']);
  assert.match(schema.find((c) => c.name === 'reviewer').description, /deepseek_agentic/);
});
