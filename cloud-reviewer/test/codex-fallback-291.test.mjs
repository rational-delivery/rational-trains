// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { costOf, fallbackKey, limitOf, noticeOnce, renderPrPosted, reviewPr, SHELL_POLICY } from '../codex-train.mjs';
import { carContext } from '../codex-pr.mjs';
import { finishTrain, runTrain } from '../lib/train-run.mjs';
import { modelStats, recordCar } from '../car-report.mjs';
import { reviewRunRows } from '../../quality/reviews.mjs';
import { recordTrainReview, recordTrainVerdicts } from '../../quality/train-reviews.mjs';
import { carFields } from '../../quality/project-fields.mjs';

// Built at run time: written out whole, a key-shaped literal is what rational-trains/ci/lib.sh's upload scan refuses.
const KEY = ['sk', `${'fake'.repeat(8)}0291`].join('-');
const RATES = { 'gpt-6.1-sol': { input: 2, cached_input: 0.1, cache_write: 2.5, output: 10 } };
const USAGE = { input_tokens: 100_000, cached_input_tokens: 40_000, output_tokens: 5_000 };
const PLAN_USAGE = { input_tokens: 20_000, cached_input_tokens: 0, output_tokens: 1_000 };
const price = (u) => costOf({ input: u.input_tokens, cached: u.cached_input_tokens, output: u.output_tokens }, 'gpt-6.1-sol', RATES);
const RESETS_ISO = '2026-11-04T03:00:00.000Z';
const RESETS = Date.parse(RESETS_ISO) / 1000;
const PLAN = Object.freeze({ kind: 'chatgpt', billing: 'subscription' });
const API_KEY = Object.freeze({ kind: 'api key', billing: 'platform key' });
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function repo(prs) {
  const dir = tmp('codex-291-repo-');
  git(dir, 'init', '-q', '-b', 'main');
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'guard.js'), 'export const guard = (s) => s;\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'base');
  const train = prs.map((pr) => {
    git(dir, 'checkout', '-q', '-b', `feat/${pr}`);
    fs.writeFileSync(path.join(dir, 'src', 'guard.js'), `export const guard = (s) => s?.user${pr} ?? null;\n`);
    git(dir, 'commit', '-qam', `feat ${pr}`);
    git(dir, 'checkout', '-q', 'main');
    git(dir, 'merge', '-q', '--no-ff', '-m', `Merge pull request #${pr} from o/feat/${pr}`, `feat/${pr}`);
    return { pr, merge: git(dir, 'rev-parse', 'HEAD'), title: `feat: guard ${pr}` };
  });
  return { dir, train, to: train.at(-1).merge };
}

// The policy words applied as the CLI applies them, to what a command the stand-in starts inherits.
const STAND_IN = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const mode = JSON.parse(fs.readFileSync(path.join(__dirname, 'mode.json'), 'utf8'));
const args = process.argv.slice(2);
const prompt = fs.readFileSync(0, 'utf8');
const pr = prompt.match(/PR #(\d+), merged as/)[1];
const key = process.env.CODEX_API_KEY;
const policy = args.filter((a, i) => args[i - 1] === '-c' && a.startsWith('shell_environment_policy.exclude=')).flatMap((a) => JSON.parse(a.slice(a.indexOf('=') + 1)));
const excluded = (name) => policy.some((p) => new RegExp('^' + p.split('*').map((s) => s.replace(/[.+?^$()|[\]{}\\]/g, '\\$&')).join('.*') + '$', 'i').test(name));
const nested = spawnSync(process.execPath, ['-e', 'process.stdout.write(JSON.stringify(process.env))'], { encoding: 'utf8', env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !excluded(k))) });
fs.appendFileSync(path.join(__dirname, 'calls.jsonl'), JSON.stringify({ pr, args, env: process.env, nested: JSON.parse(nested.stdout) }) + '\n');
const on = (list) => (list ?? []).map(String).includes(pr);
const say = (e) => process.stdout.write(JSON.stringify(e) + '\n');
if (!key && on(mode.limit)) {
  if (on(mode.planUsage)) say({ type: 'turn.completed', usage: mode.planTokens });
  say({ type: 'turn.failed', error: { message: 'You have hit your usage limit.', codex_error_info: 'usage_limit_reached', resets_at: mode.resetsAt } });
  process.exit(1);
}
if (!key && on(mode.other)) {
  say({ type: 'turn.failed', error: { message: 'usage_limit_reached: you have hit your usage limit' } });
  process.stderr.write('ERROR: usage_limit_reached\n');
  process.exit(1);
}
if (!key && mode.stream) {
  mode.stream.forEach(say);
  process.stderr.write(mode.stderr ?? '');
  process.exit(1);
}
if (key && on(mode.retryFails)) {
  process.stderr.write('the retry failed on ' + key + '\n');
  process.exit(1);
}
fs.writeFileSync(args[args.indexOf('-o') + 1], 'NO FINDINGS');
say({ type: 'item.completed', item: { type: 'command_execution', command: 'cat src/guard.js', exit_code: 0 } });
if (key) say({ type: 'item.completed', item: { type: 'command_execution', command: 'echo ' + key, exit_code: 0 } });
say({ type: 'turn.completed', usage: mode.tokens });
`;

function standIn() {
  const dir = tmp('codex-291-bin-');
  fs.writeFileSync(path.join(dir, 'codex'), `#!${process.execPath}\n${STAND_IN}`, { mode: 0o755 });
  const calls = path.join(dir, 'calls.jsonl');
  return {
    dir,
    mode: (m) => (fs.writeFileSync(path.join(dir, 'mode.json'), JSON.stringify({ tokens: USAGE, planTokens: PLAN_USAGE, resetsAt: RESETS, ...m })), fs.rmSync(calls, { force: true })),
    calls: () => fs.readFileSync(calls, 'utf8').trim().split('\n').map((l) => JSON.parse(l)),
  };
}

async function withEnv(vars, fn) {
  const before = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  const put = (k, v) => (v === undefined ? delete process.env[k] : (process.env[k] = v));
  for (const [k, v] of Object.entries(vars)) put(k, v);
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(before)) put(k, v);
  }
}

async function heard(fn) {
  const said = [];
  const write = process.stderr.write;
  process.stderr.write = (s) => (said.push(String(s)), true);
  try {
    return { value: await fn(), said: said.join('') };
  } finally {
    process.stderr.write = write;
  }
}

const review = (codex, r, out, extra) =>
  withEnv({ PATH: `${codex.dir}${path.delimiter}${process.env.PATH}`, OPENAI_API_KEY: undefined, CODEX_API_KEY: undefined, ...extra.env }, () =>
    runTrain({ repo: r.dir, to: r.to, train: r.train, out, parallel: 3, review: reviewPr, extra: { model: 'gpt-6.1-sol', effort: 'high', timeoutMs: 30_000, rates: RATES, ...extra } }),
  );

const filesUnder = (dir) => fs.readdirSync(dir, { recursive: true }).map((f) => path.join(dir, String(f))).filter((f) => fs.statSync(f).isFile());
const marksOf = (r) => ({ billing: r.billing, planLimitHit: r.planLimitHit, fallback: r.fallback, costUsd: r.costUsd, planCostUsd: r.planCostUsd, resetsAt: r.resetsAt });

const WINDOW_MS = 5 * 3600_000;
const IN_WINDOW = Math.floor(Date.parse('2026-11-03T20:30:00Z') / WINDOW_MS) * WINDOW_MS + 60_000;

let ran;
const made = [];
after(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});
const runs = () =>
  (ran ??= (async () => {
    const r = repo([901, 902, 903, 904]);
    const codex = standIn();
    const out = tmp('codex-291-run-');
    const noticeDir = tmp('codex-291-notice-');
    made.push(r.dir, codex.dir, out, noticeDir);
    const pushed = [];
    const notice = (line) => noticeOnce(line, { dir: noticeDir, now: IN_WINDOW, push: async (l) => (pushed.push(l), true) });
    codex.mode({ limit: [901, 902, 903], planUsage: [901], retryFails: [902] });
    const keyed = await heard(() => review(codex, r, path.join(out, 'key'), { login: PLAN, fallbackKey: () => KEY, notice }));
    const calls = codex.calls();
    codex.mode({ limit: [901] });
    const none = await heard(() => review(codex, { ...r, train: r.train.slice(0, 1) }, path.join(out, 'none'), { login: PLAN, fallbackKey: () => null, notice }));
    return { r, out, pushed, calls, said: keyed.said + none.said, results: keyed.value, noKey: none.value[0], noKeyCalls: codex.calls() };
  })());

test('the limit is an error event that carries its code; its words, another code or another event are not', () => {
  const line = (e) => JSON.stringify(e);
  assert.deepEqual(limitOf(line({ type: 'turn.failed', error: { message: 'x', codex_error_info: 'usage_limit_reached', resets_at: RESETS } })), { resetsAt: RESETS_ISO });
  assert.deepEqual(limitOf(`noise\n${line({ type: 'error', message: 'x', codex_error_info: { usage_limit_reached: { resets_at: RESETS_ISO } } })}`), { resetsAt: RESETS_ISO });
  assert.deepEqual(limitOf(line({ type: 'turn.failed', error: { additional_details: { error: { type: 'usage_limit_reached' } } } })), { resetsAt: null });
  assert.equal(limitOf(line({ type: 'turn.failed', error: { message: 'usage_limit_reached: you have hit your usage limit' } })), null);
  assert.equal(limitOf(line({ type: 'turn.failed', error: { message: 'busy', codex_error_info: 'server_overloaded' } })), null);
  assert.equal(limitOf(line({ type: 'item.completed', item: { type: 'agent_message', text: 'usage_limit_reached' } })), null);
  assert.equal(limitOf('ERROR: usage_limit_reached'), null);
  assert.equal(fallbackKey({ settings: () => ({ get: (k) => (k === 'openaiApiKey' ? KEY : null) }) }), KEY);
  assert.equal(fallbackKey({ settings: () => { throw new Error('refused'); } }), null);
});

test('an API-key login is never retried and differs only by the policy words; any other failure on a plan is not retried', async () => {
  const r = repo([901]);
  const codex = standIn();
  const out = tmp('codex-291-key-');
  const never = () => assert.fail('no key is read');
  try {
    codex.mode({ limit: [901] });
    const [keyed] = await heard(() => review(codex, r, path.join(out, 'key'), { login: API_KEY, fallbackKey: never, env: { OPENAI_API_KEY: KEY } })).then((x) => x.value);
    const [call] = codex.calls();
    assert.deepEqual([codex.calls().length, keyed.gate, keyed.billing, 'planLimitHit' in keyed, 'fallback' in keyed], [1, 'FAIL (exit 1, empty answer)', 'platform key', false, false]);
    assert.equal(SHELL_POLICY, 'shell_environment_policy.exclude=["*KEY*"]');
    assert.deepEqual(call.args.slice(5).map((a) => a.replace(/^.*codex-291-key-[^/]+\/key\//, '<out>/')), ['--json', '-o', '<out>/pr-901/answer.md', '-c', 'model="gpt-6.1-sol"', '-c', 'model_reasoning_effort="high"', '-c', SHELL_POLICY, '-']);
    assert.equal(call.env.OPENAI_API_KEY, KEY, 'the key path keeps its key');
    assert.ok(!Object.values(call.nested).includes(KEY), "the model's own commands do not");

    codex.mode({ other: [901] });
    const [plan] = await heard(() => review(codex, r, path.join(out, 'other'), { login: PLAN, fallbackKey: never })).then((x) => x.value);
    assert.deepEqual([codex.calls().length, plan.gate, plan.billing, plan.planLimitHit, plan.fallback], [1, 'FAIL (exit 1, empty answer)', 'subscription', false, false]);
  } finally {
    for (const d of [r.dir, codex.dir, out]) fs.rmSync(d, { recursive: true, force: true });
  }
});

test('on the limit a plan run retries once, the key in that child alone, and one notice goes for three parallel fallbacks', async () => {
  const { calls, results, noKey, noKeyCalls, pushed, said } = await runs();
  const of = (pr) => calls.filter((c) => c.pr === String(pr));
  for (const pr of [901, 902, 903]) {
    const [plan, retry, more] = of(pr);
    assert.ok(plan && retry && !more, `PR #${pr} ran twice`);
    assert.ok(!Object.values(plan.env).includes(KEY), 'the plan attempt has no key');
    assert.equal(retry.env.CODEX_API_KEY, KEY);
    assert.ok(!Object.values(retry.nested).includes(KEY), 'a command the model starts sees no key');
  }
  assert.deepEqual([of(904).length, noKeyCalls.length, process.env.CODEX_API_KEY], [1, 1, undefined]);
  const [r901, r902, r903, r904] = results;
  const resets = { resetsAt: RESETS_ISO };
  assert.deepEqual(marksOf(r901), { billing: 'platform key', planLimitHit: true, fallback: true, costUsd: price(USAGE), planCostUsd: price(PLAN_USAGE), ...resets });
  assert.deepEqual(marksOf(r902), { billing: 'platform key', planLimitHit: true, fallback: true, costUsd: null, planCostUsd: null, ...resets });
  assert.equal(r902.gate, 'FAIL (exit 1, empty answer)');
  assert.deepEqual(marksOf(r903).planCostUsd, null, 'a plan attempt that reported no usage: unknown');
  assert.deepEqual(marksOf(r904), { billing: 'subscription', planLimitHit: false, fallback: false, costUsd: price(USAGE), planCostUsd: undefined, resetsAt: undefined });
  assert.deepEqual(marksOf(noKey), { billing: 'subscription', planLimitHit: true, fallback: false, costUsd: null, planCostUsd: undefined, ...resets });
  assert.equal(noKey.gate, "FAIL (the plan's limit is reached, no fallback key; it resets 2026-11-04 03:00 UTC)");
  assert.match(said, /PR #901: the plan's usage limit is reached \(it resets 2026-11-04 03:00 UTC\); retrying once on the Platform key/);
  assert.match(said, /no fallback key \(OPENAI_API_KEY in rational-trains\.env\), so not retried/);
  assert.equal(pushed.length, 1);
  assert.match(pushed[0], /^codex: the ChatGPT plan's usage limit is reached \(it resets 2026-11-04 03:00 UTC\); its reviews retry on the Platform key \(PR #90[123] first\)$/);
});

test('the key is in no file, log line, report or posted text, the failed retry included', async () => {
  const { out, said, results, noKey } = await runs();
  const report = tmp('codex-291-report-');
  try {
    await finishTrain({ results: [...results, noKey], to: 'f'.repeat(40), trainIssue: 231, reviewer: 'codex', source: 'codex-train', model: 'gpt-6.1-sol', effort: 'high', title: 'Codex train review', letter: 'C', harnessLine: null, out: report, started: Date.now(), record: async () => ({ run: null, file: null }) });
    const texts = [...filesUnder(out), ...filesUnder(report)].map((f) => fs.readFileSync(f, 'utf8'));
    assert.ok(texts.some((t) => t.includes('[redacted]')), 'the retry echoed it, and it was scrubbed');
    assert.ok(texts.some((t) => /"stderrTail": "the retry failed on \[redacted\]/.test(t)));
    for (const text of [...texts, said, ...results.map(renderPrPosted), JSON.stringify(results)]) assert.ok(!text.includes(KEY));
  } finally {
    fs.rmSync(report, { recursive: true, force: true });
  }
});

test('a mixed close-out keeps its total first, then each billing', async () => {
  const { results } = await runs();
  const report = tmp('codex-291-mixed-');
  try {
    const [r901, , , r904] = results;
    await finishTrain({ results: [r901, r904], to: 'f'.repeat(40), trainIssue: 231, reviewer: 'codex', source: 'codex-train', model: 'gpt-6.1-sol', effort: 'high', title: 'Codex train review', letter: 'C', harnessLine: null, out: report, started: Date.now(), record: async () => ({ run: null, file: null }) });
    const head = fs.readFileSync(path.join(report, 'report.md'), 'utf8');
    assert.match(head, new RegExp(` · ~\\$${2 * price(USAGE)} \\(platform key \\$${price(USAGE)}, subscription \\$${price(USAGE)}\\)`));
    assert.match(head, /#### PR #901: [^\n]*\n\n[^\n]*\(platform key, the plan's limit, it resets 2026-11-04 03:00 UTC, retried on the Platform key; the plan's attempt ~\$0\.05 at API prices\)/);
  } finally {
    fs.rmSync(report, { recursive: true, force: true });
  }
});

const AT = '2026-11-03T22:00:00.000Z';
const finding = { severity: 'P2', title: 'a guard', where: 'src/guard.js:1' };
const plans = (row) => Object.fromEntries(Object.entries(row).filter(([k]) => ['billing', 'cost_usd', 'plan_limit_hit', 'fallback', 'plan_cost_usd'].includes(k)));
const carRows = async (result, recordImpl) => {
  const round = { head: result.merge, recordedAt: AT, codex: modelStats(result, [], 'Codex'), findings: [{ id: 'C1', model: 'Codex', kind: 'kept', ...finding, verdict: 'real', also: [] }] };
  const done = await recordCar(result.pr, { rounds: [round], lateRows: [] }, { recordImpl, syncImpl: async () => ({ ok: true }) });
  return done.written;
};
const keep = (calls) => async (tables) => (calls.push(tables), { ok: true });

test('the rows written on both paths carry the marks, a rewritten verdict keeps them, and To Pay is the retry alone', async () => {
  const { results, noKey } = await runs();
  const [r901, r902, , r904] = results;
  const fell = { billing: 'platform key', cost_usd: price(USAGE).toFixed(3), plan_limit_hit: true, fallback: true, plan_cost_usd: price(PLAN_USAGE).toFixed(3) };
  const failed = { billing: 'platform key', cost_usd: null, plan_limit_hit: true, fallback: true };
  const none = { billing: 'subscription', cost_usd: null, plan_limit_hit: true, fallback: false };
  const plain = { billing: 'subscription', cost_usd: price(USAGE).toFixed(3), plan_limit_hit: false, fallback: false };
  const writes = [];
  for (const r of [r901, r902, noKey, r904]) await carRows(r, keep(writes));
  const calls = writes.filter((t) => t.review_runs);
  assert.deepEqual(calls.map((t) => plans(t.review_runs[0])), [fell, failed, none, plain]);
  const { planLimitHit: _a, fallback: _b, ...legacy } = r904;
  assert.deepEqual(Object.keys(reviewRunRows({ pr: 904, rounds: [{ head: r904.merge, codex: modelStats(legacy, [], 'Codex') }] })[0]).filter((k) => k.startsWith('plan') || k === 'fallback'), [], 'a row from before sends none');

  const dir = tmp('codex-291-train-');
  try {
    const file = path.join(dir, 'train-231.json');
    const written = [];
    await recordTrainReview({ train: 231, reviewer: 'codex', results: [r901, r902, { ...r904, kept: [finding] }], model: 'gpt-6.1-sol', effort: 'high', to: r904.merge, source: 'codex-train', file, recordImpl: keep(written) });
    await recordTrainReview({ train: 231, reviewer: 'codex', results: [noKey], model: 'gpt-6.1-sol', effort: 'high', to: r904.merge, source: 'codex-train', file, recordImpl: keep(written), runAt: '2026-11-03T23:00:00.000Z' });
    await recordTrainVerdicts({ train: 231, given: [['C1', { verdict: 'real', note: 'fixed' }]], file, recordImpl: keep(written) });
    const rows = written.at(-1);
    assert.deepEqual(rows.review_runs.map(plans), [fell, failed, plain, none], 're-triaged, every brief keeps its marks');
    assert.equal(rows.findings[0].verdict, 'real');

    const car = { pr: 901, car_issue: 291, train_issue: 231, version: '0.7.12', state: 'OPEN' };
    const sonnet = { round: '1', head: r901.merge, reviewer: 'sonnet', billing: 'subscription', gate: 'PASS', kept: '0', cost_usd: '1.000' };
    assert.equal(carFields({ car, reviews: [sonnet, calls[0].review_runs[0]] })['To Pay (USD)'], Math.round(price(USAGE) * 100) / 100);
    assert.equal(carFields({ car, reviews: [sonnet, calls[1].review_runs[0]] })['To Pay (USD)'], null, 'a failed retry that reported no cost is unknown To Pay');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a table without the new columns still gets every row, without them, and the run says so', async () => {
  const { results } = await runs();
  const [r901] = results;
  const behind = (calls) => async (tables) => {
    calls.push(tables);
    const late = ['plan_limit_hit', 'fallback', 'plan_cost_usd'].find((c) => (tables.review_runs ?? []).some((row) => c in row));
    return late ? { ok: false, error: `review_runs: row 0 refused: [{"reason":"invalid","location":"${late}","message":"no such field: ${late}."}]` } : { ok: true, written: {} };
  };
  const car = [];
  const carSaid = await heard(() => carRows(r901, behind(car)));
  assert.equal(carSaid.value.ok, true);
  assert.deepEqual(car.map((t) => [t.review_runs?.length, t.review_runs && Object.keys(plans(t.review_runs[0])).length, t.findings?.length, t.car_events?.length]), [[1, 5, 1, undefined], [1, 4, 1, undefined], [1, 3, 1, undefined], [1, 2, 1, undefined], [undefined, undefined, undefined, 1]]);
  assert.ok('methodology_version' in car.at(-2).review_runs[0], 'a column the table has is kept');
  assert.match(carSaid.said, /review_runs has no plan_limit_hit, fallback, plan_cost_usd yet \(bash rational-trains\/quality\/setup\.sh --tables adds them\): PR #901's rows went without them/);

  const dir = tmp('codex-291-behind-');
  try {
    const train = [];
    const trainSaid = await heard(() => recordTrainReview({ train: 231, reviewer: 'codex', results: [{ ...r901, kept: [finding] }], model: 'gpt-6.1-sol', effort: 'high', to: r901.merge, source: 'codex-train', file: path.join(dir, 'train-231.json'), recordImpl: behind(train) }));
    assert.deepEqual(train.map((t) => [t.review_runs.length, Object.keys(plans(t.review_runs[0])).length, t.findings.length]), [[1, 5, 1], [1, 4, 1], [1, 3, 1], [1, 2, 1]]);
    assert.match(trainSaid.said, /train #231's rows went without them/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  const sonnet = [];
  const round = { head: r901.merge, sonnet: modelStats({ head: r901.merge, gate: 'PASS', kept: [], dropped: [], model: 'claude-sonnet-5-5' }, [], 'Sonnet') };
  await recordCar(901, { rounds: [round], lateRows: [] }, { recordImpl: behind(sonnet), syncImpl: async () => ({ ok: true }) });
  assert.equal(sonnet.length, 1, 'a row with no marks goes once');
});

test('one notice per 5-hour window, whoever asks', async () => {
  const dir = tmp('codex-291-window-');
  const pushed = [];
  const push = async (line) => (pushed.push(line), true);
  const at = IN_WINDOW;
  try {
    assert.deepEqual(await Promise.all([1, 2, 3].map((n) => noticeOnce(`n${n}`, { dir, now: at, push }))).then((x) => x.filter(Boolean).length), 1);
    assert.equal(noticeOnce('again', { dir, now: at + 3600_000, push }), false);
    assert.equal(await noticeOnce('next', { dir, now: at + 5 * 3600_000, push }), true);
    assert.equal(pushed.length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const SENTENCE = 'You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at Dec 30th, 2026 1:39 PM.';
const STREAM_0166 = [{ type: 'thread.started', thread_id: 't' }, { type: 'turn.started' }, { type: 'error', message: SENTENCE }, { type: 'turn.failed', error: { message: SENTENCE } }];

async function reviewed(mode, extra) {
  const r = repo([901]);
  const codex = standIn();
  const out = tmp('codex-2745-');
  try {
    codex.mode(mode);
    const { value } = await heard(() => review(codex, r, path.join(out, 'run'), { login: PLAN, notice: () => true, ...extra }));
    return { result: value[0], keys: codex.calls().map((c) => c.env.CODEX_API_KEY ?? null) };
  } finally {
    for (const d of [r.dir, codex.dir, out]) fs.rmSync(d, { recursive: true, force: true });
  }
}

// protects: a CLI that sends the plan's limit with no code leaving a release's review without its retry on the key (process)
test('[2745-b09bbe] the 0.166 stream, a sentence and no code, is retried once on the key, and its row carries both marks', async () => {
  const { result, keys } = await reviewed({ stream: STREAM_0166 }, { fallbackKey: () => KEY });
  assert.deepEqual(keys, [null, KEY]);
  assert.deepEqual(marksOf(result), { billing: 'platform key', planLimitHit: true, fallback: true, costUsd: price(USAGE), planCostUsd: null, resetsAt: undefined });
  const dir = tmp('codex-2745-train-');
  try {
    const written = [];
    await recordTrainReview({ train: 231, reviewer: 'codex', results: [result], model: 'gpt-6.1-sol', effort: 'high', to: result.merge, source: 'codex-train', file: path.join(dir, 'train-231.json'), recordImpl: keep(written) });
    const [row] = written[0].review_runs;
    assert.deepEqual([row.plan_limit_hit, row.fallback], [true, true]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: a car's review spending the Platform key, or reading its plan limit as an ordinary failure (process)
test("[2745-a529f4] the same stream in a car's review is not retried and reads as the plan's limit", async () => {
  const { result, keys } = await reviewed({ stream: STREAM_0166 }, carContext({ fallbackKey: () => assert.fail('a car reads no key') }));
  assert.deepEqual(keys, [null]);
  assert.deepEqual([result.gate, result.billing, result.planLimitHit, result.fallback], ['FAIL (Codex: plan limit reached, not run)', 'subscription', true, false]);
});

// protects: words the model or a tool wrote spending the owner's key (unit, and process for stderr)
test("[2745-ff2c6f] the sentence in an agent's message, inside another message or on stderr is no limit", async () => {
  const said = { type: 'item.completed', item: { type: 'agent_message', text: SENTENCE, message: SENTENCE } };
  const inside = { type: 'error', message: `stream error: ${SENTENCE}` };
  const elsewhere = [{ type: 'turn.failed', message: SENTENCE, error: { message: 'busy' } }, { type: 'error', message: 'busy', error: { message: SENTENCE } }, { type: 'turn.failed' }];
  for (const e of [said, inside, ...elsewhere]) assert.equal(limitOf(JSON.stringify(e)), null, JSON.stringify(e));
  assert.equal(limitOf(SENTENCE), null);

  const { result, keys } = await reviewed({ stream: [said, inside], stderr: `${SENTENCE}\n` }, { fallbackKey: () => assert.fail('no key is read') });
  assert.deepEqual(keys, [null]);
  assert.deepEqual([result.planLimitHit, result.fallback], [false, false]);
});

// protects: the straight apostrophe missed, a reset time guessed from the sentence, or one lost behind it (unit)
test('the sentence counts with either apostrophe, and the reset time comes from resets_at alone, wherever the stream has it', () => {
  const stream = (...events) => events.map((e) => JSON.stringify(e)).join('\n');
  const spoken = { type: 'error', message: SENTENCE };
  assert.deepEqual(limitOf(stream(...STREAM_0166)), { resetsAt: null });
  assert.deepEqual(limitOf(stream({ type: 'turn.failed', error: { message: SENTENCE.replace('’', "'") } })), { resetsAt: null });
  assert.deepEqual(limitOf(stream(spoken, { type: 'turn.failed', error: { message: 'x', codex_error_info: 'usage_limit_reached', resets_at: RESETS } })), { resetsAt: RESETS_ISO });
  assert.deepEqual(limitOf(stream({ ...spoken, resets_at: RESETS }, spoken)), { resetsAt: RESETS_ISO });
});
