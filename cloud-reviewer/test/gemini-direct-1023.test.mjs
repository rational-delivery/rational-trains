// Imported first: the made-up names, before the code it tests.
import { FAKE } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { callVertex, GENERATION_CONFIG, MAX_PROMPT_TOKENS, requestBody, reviewToolless, tokensOf, vertexUrl } from '../lib/direct.mjs';
import { changedReadOf, findingsOf, NEVER_AGAIN, LATE_KEYS, paidOf, parseVerdict, renderCar, renderTrain, REVIEWERS } from '../car-report.mjs';
import { withEarlierRuns } from '../cloud-run.mjs';
import { NAME, noReview, runKey } from '../gemini-direct.mjs';
import { leftOut } from '../lib/ladder.mjs';
import { BILLING, findingRows, HARNESS, idParts, REVIEWER_KEYS, reviewRunRows } from '../../quality/reviews.mjs';
import { runRow } from '../../quality/gemini-runs.mjs';
import { REVIEWERS as CAR_SETTINGS_REVIEWERS } from '../../train/settings.mjs';
import { PROMPTS_DIR } from '../../lib/prompts.mjs';
import { CONTEXT, copied, copies } from './image-layout.mjs';

const REVIEW = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'review.mjs');
const MODEL = 'gemini-3.1-pro-preview';

const repo = ({ big = 0 } = {}) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'direct-repo-'));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8' }).trim();
  git('init', '-q');
  fs.writeFileSync(path.join(cwd, 'a.js'), 'const rate = 1;\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  fs.writeFileSync(path.join(cwd, 'a.js'), 'const rate = latestRate ?? 0;\n');
  fs.writeFileSync(path.join(cwd, 'b.js'), `export const total = (xs) => xs.reduce((s, x) => s + x, 0);\n${'// padding\n'.repeat(big)}`);
  git('add', '-A');
  git('commit', '-q', '-m', 'head');
  return { cwd, base: git('rev-parse', 'HEAD~1'), head: git('rev-parse', 'HEAD') };
};

const FINDING = [
  '### [P2] A missing rate falls back to 0',
  'File: a.js:1',
  'Quote:',
  '```',
  'const rate = latestRate ?? 0;',
  '```',
  'Scenario: no rate -> every amount shows as 0.',
  'Fix: return null.',
  '',
  '### [P2] A made-up quote',
  'File: b.js:1',
  'Quote:',
  '```',
  'export const total = (xs) => xs.length * 2;',
  '```',
  'Scenario: x.',
  'Fix: y.',
  '',
  '## Known issues',
  '- b.js:1 the name is vague',
].join('\n');

const reply = (text, usage = { promptTokenCount: 1000, totalTokenCount: 1500 }, finishReason = 'STOP') =>
  JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: 'thinking out loud', thought: true }, { text }] }, finishReason }], usageMetadata: usage });

const standIn = (replies) => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    const next = replies[Math.min(calls.length - 1, replies.length - 1)];
    if (typeof next === 'function') return next(init);
    return new Response(next.body, { status: next.status ?? 200, headers: next.headers ?? {} });
  };
  return { calls, fetchImpl };
};

const review = (r, o = {}) => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'direct-out-'));
  let tokens = 0;
  const getToken = async () => {
    tokens++;
    return 'stand-in-token';
  };
  return reviewToolless({ repo: r.cwd, base: r.base, head: r.head, prLine: 'PR #1: test', model: MODEL, project: FAKE.project, out, getToken, sleep: async () => {}, ...o }).then((result) => ({ result, out, tokens: () => tokens }));
};

test('the request carries HIGH thinking and temperature 1, as the CLI sends them, and no tools', async () => {
  assert.deepEqual(GENERATION_CONFIG, { temperature: 1, topP: 0.95, topK: 64, thinkingConfig: { includeThoughts: true, thinkingLevel: 'HIGH' } });
  const body = requestBody('the prompt');
  assert.deepEqual(Object.keys(body).sort(), ['contents', 'generationConfig']);
  assert.deepEqual(body.contents, [{ role: 'user', parts: [{ text: 'the prompt' }] }]);
  const { calls, fetchImpl } = standIn([{ body: reply('NO FINDINGS') }]);
  await review(repo(), { fetchImpl });
  assert.equal(calls.length, 1, 'one request, no agent loop');
  const sent = JSON.parse(calls[0].init.body);
  assert.equal(sent.generationConfig.thinkingConfig.thinkingLevel, 'HIGH');
  assert.equal(sent.generationConfig.temperature, 1);
  assert.equal(sent.tools, undefined);
  assert.equal(sent.systemInstruction, undefined);
  assert.equal(calls[0].url, `https://aiplatform.googleapis.com/v1/projects/example-project/locations/global/publishers/google/models/${MODEL}:generateContent`);
  assert.equal(calls[0].init.headers.Authorization, 'Bearer stand-in-token');
});

test('a prompt over the cap fails loudly, names the files left out, and sends nothing', async () => {
  assert.equal(MAX_PROMPT_TOKENS, 400_000);
  const { calls, fetchImpl } = standIn([{ body: reply('NO FINDINGS') }]);
  const { result, tokens } = await review(repo({ big: 400 }), { fetchImpl, maxPromptTokens: 2000 });
  assert.match(result.gate, /^FAIL \(the prompt is about [\d,]+ tokens, over the 2,000-token cap: nothing was sent, so none of the 2 changed files was reviewed\. Left out: b\.js ~[\d,]+, a\.js ~\d+\. /);
  assert.deepEqual(result.leftOut, ['b.js', 'a.js']);
  assert.equal(calls.length, 0, 'nothing reached the model');
  assert.equal(tokens(), 0, 'not even a token was asked for');
  assert.deepEqual([result.fileReads, result.changedRead, result.kept.length], [0, 0, 0]);
  assert.equal(result.costUsd, undefined, 'nothing was billed, so no cost is claimed');
});

test('one request gives the same result fields, through the same quote gate', async () => {
  const r = repo();
  const { fetchImpl } = standIn([{ body: reply(FINDING, { promptTokenCount: 250_000, cachedContentTokenCount: 0, totalTokenCount: 254_000 }) }]);
  const { result, out } = await review(r, { fetchImpl });
  for (const field of ['kind', 'model', 'geminiVersion', 'checkout', 'base', 'head', 'prLine', 'gate', 'fileReads', 'attempts', 'toolCalls', 'refusedTools', 'changedRead', 'unreadChanged', 'kept', 'dropped', 'stray', 'noFindings', 'sideNotes', 'diffFiles', 'omittedFiles', 'binaryFiles', 'skippedFiles', 'tokens', 'costUsd', 'seconds']) {
    assert.ok(field in result, `no ${field}`);
  }
  assert.equal(result.kind, 'gemini-review');
  assert.equal(result.harness, 'toolless');
  assert.equal(result.gate, 'PASS');
  assert.deepEqual(result.kept.map((k) => k.where), ['a.js:1']);
  assert.equal(result.dropped.length, 1, 'the made-up quote is dropped');
  assert.deepEqual([result.fileReads, result.changedRead, result.diffFiles], [2, 2, 2]);
  assert.deepEqual(result.handed.sent, ['a.js', 'b.js']);
  assert.match(result.sideNotes, /^## Known issues/);
  assert.deepEqual(result.tokens, { input: 250_000, cached: 0, output: 4_000, total: 254_000, largestPrompt: 250_000 });
  assert.equal(result.priceTier, 'long');
  assert.equal(result.costUsd, 1.072);
  const prompt = fs.readFileSync(path.join(out, 'prompt.txt'), 'utf8');
  assert.match(prompt, /<file path="b\.js">/);
  assert.match(prompt, /You have no tools/);
  assert.doesNotMatch(fs.readFileSync(path.join(out, 'answer.md'), 'utf8'), /thinking out loud/);
});

test('no answer reads nothing; an empty answer and a 429 are tried once more; a timeout is not', async () => {
  const r = repo();
  const refused = await review(r, { fetchImpl: standIn([{ status: 400, body: JSON.stringify({ error: { message: 'bad request' } }) }]).fetchImpl });
  assert.equal(refused.result.gate, 'FAIL (HTTP 400: bad request)');
  assert.deepEqual([refused.result.fileReads, refused.result.changedRead], [0, 0]);

  const empty = standIn([{ body: reply('', { promptTokenCount: 100, totalTokenCount: 120 }) }, { body: reply('NO FINDINGS', { promptTokenCount: 100, totalTokenCount: 130 }) }]);
  const retried = await review(r, { fetchImpl: empty.fetchImpl });
  assert.equal(empty.calls.length, 2);
  assert.equal(retried.result.gate, 'PASS (no findings)');
  assert.equal(retried.result.attempts, 2);
  assert.deepEqual(retried.result.tokens, { input: 200, cached: 0, output: 50, total: 250, largestPrompt: 100 }, 'both attempts are billed');

  const limited = standIn([{ status: 429, body: '{}', headers: { 'retry-after': '1' } }, { body: reply('NO FINDINGS') }]);
  assert.equal((await review(r, { fetchImpl: limited.fetchImpl })).result.gate, 'PASS (no findings)');
  assert.equal(limited.calls.length, 2);

  const hang = standIn([(init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))))]);
  const slow = await review(r, { fetchImpl: hang.fetchImpl, timeoutMs: 50 });
  assert.match(slow.result.gate, /^FAIL \(timed out after/);
  assert.equal(hang.calls.length, 1, 'a timeout is not tried again');
  assert.equal(slow.result.changedRead, 0);

  const cut = await review(r, { fetchImpl: standIn([{ body: reply(FINDING, undefined, 'MAX_TOKENS') }]).fetchImpl });
  assert.match(cut.result.gate, /^FAIL \(cut off: finish MAX_TOKENS/);
});

test('review.mjs --harness toolless runs no Gemini CLI', () => {
  const r = repo();
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'direct-bin-'));
  const ran = path.join(bin, 'ran');
  for (const name of ['gemini', 'gcloud']) fs.writeFileSync(path.join(bin, name), `#!/bin/sh\necho ${name} >> ${JSON.stringify(ran)}\nexit 1\n`, { mode: 0o755 });
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, GOOGLE_CLOUD_LOCATION: 'no place!' };
  delete env.CLOUD_RUN_JOB;
  delete env.K_SERVICE;
  const run = (args) => {
    const p = spawnSync(process.execPath, [REVIEW, '--repo', r.cwd, '--base', r.base, '--head', r.head, '--out', fs.mkdtempSync(path.join(os.tmpdir(), 'direct-out-')), ...args], { encoding: 'utf8', env });
    return JSON.parse(p.stdout.trim().split('\n').pop());
  };
  const result = run(['--harness', 'toolless']);
  assert.equal(result.harness, 'toolless');
  assert.equal(result.gate, 'FAIL (not a location: no place!)');
  assert.equal(fs.existsSync(ran), false, 'neither gemini nor gcloud was started');
  assert.match(run(['--harness', 'tooless']).gate, /^FAIL \(--harness is agentic or toolless, not tooless\)$/);
});

test('the car report shows the paid cost, and a toolless review that did not happen read nothing', () => {
  const head = 'd'.repeat(40);
  const sonnet = { head, gate: 'PASS (no findings)', kept: [], dropped: [], model: 'claude-sonnet-5-5', changedRead: 3, readable: 3, seconds: 60, costUsd: 0.5 };
  const gemini = { head, gate: 'PASS (no findings)', kept: [], dropped: [], model: 'gemini-4-argon', changedRead: 3, diffFiles: 3, seconds: 300, costUsd: 8.785, costEffectiveUsd: 4.393, discount: { name: 'gemini-4-argon-50-off-launch' } };
  const deepseek = { head, harness: 'toolless', gate: 'FAIL (timed out after 15 min)', kept: [], dropped: [], model: 'deepseek-v4-pro', changedRead: 3, readable: 3, usage: null, costUsd: null, seconds: 900 };
  const body = renderCar({ pr: 1021, head, tests: null, sonnet, gemini, deepseek, rows: findingsOf({ sonnet, gemini, deepseek }), version: null });
  assert.match(body, /^\| cost \| \$0\.50 \(subscription\) \| \$4\.39 \(credits; \$8\.79 at list\) \| – \|$/m);
  assert.match(body, /^\| changed files read \| 3\/3 \(100%\) \| 3\/3 \(100%\) \| 0\/3 \(0%\) \|$/m);
  assert.equal(changedReadOf(deepseek, 'toolless'), 0);
  assert.equal(changedReadOf({ ...deepseek, gate: 'PASS (no findings)' }, 'toolless'), 3);
  assert.equal(changedReadOf({ ...deepseek, gate: 'FAIL (cut off: finish length, the answer may be incomplete)', usage: { output: 9000 } }, 'toolless'), 3);
  assert.equal(changedReadOf({ ...deepseek, gate: 'FAIL (no findings and no "NO FINDINGS": not a review)', tokens: { output: 900 } }, 'toolless'), 3);
  assert.equal(changedReadOf({ ...gemini, gate: 'FAIL (empty answer)' }, 'agentic'), 3, 'an agentic run read what its tools opened');
  const both = JSON.parse(withEarlierRuns(JSON.stringify({ execution: 'e2', head, costUsd: 2, costEffectiveUsd: 1 }), { execution: 'e1', head, costUsd: 8.785, costEffectiveUsd: 4.393 }));
  assert.deepEqual([both.headCostUsd, both.headCostEffectiveUsd, paidOf(both)], [10.785, 5.393, 5.393]);
  const data = JSON.parse(body.match(/<!-- car-report-data (\{.*\}) -->/)[1]);
  assert.match(renderTrain([data, data]), /^\| cost \| \$1\.00 \(subscription\) \| \$8\.79 \(credits; \$17\.57 at list\) \| \$0\.00 \+ 2 unknown \(platform key\) \|$/m);
});

test('the toolless run is gemini_toolless, its own reviewer, harness toolless', () => {
  const head = 'e'.repeat(40);
  const gemini = { head, harness: 'agentic', gate: 'PASS', kept: [{ severity: 'P2', title: 'missing rate', where: 'a.js:1' }], dropped: [], model: MODEL, changedRead: 1, diffFiles: 1, seconds: 300, costUsd: 2 };
  const gemini_toolless = { head, harness: 'toolless', gate: 'PASS', kept: [{ severity: 'P2', title: 'missing rate', where: 'a.js:2' }], dropped: [], model: MODEL, changedRead: 1, diffFiles: 1, seconds: 60, costUsd: 0.4 };
  const rows = findingsOf({ gemini, gemini_toolless });
  assert.deepEqual(rows.map((r) => [r.id, r.model, r.also]), [['G1', 'Gemini', ['T1']], ['T1', 'Gemini toolless', ['G1']]]);
  const body = renderCar({ pr: 1023, head, tests: null, gemini, gemini_toolless, rows, version: null });
  assert.match(body, /^\| \| Sonnet 5\.6 \| Gemini \| Gemini, toolless \(one request\) \|$/m);
  assert.match(body, /Gemini toolless is the same model in ONE Vertex request/);
  assert.deepEqual(parseVerdict('R1TD2=real:x'), ['R1TD2', { verdict: 'real', note: 'x' }]);
  assert.ok(NEVER_AGAIN.includes(NAME) && LATE_KEYS.includes(NAME));
  assert.equal(leftOut(NAME, 2), true, 'round 1 only');
  assert.equal(REVIEWERS.find((r) => r.key === NAME).letter, 'T');

  const data = JSON.parse(body.match(/<!-- car-report-data (\{.*\}) -->/)[1]);
  const runs = reviewRunRows({ pr: 1023, rounds: [{ head, ...data, findings: rows.map((r) => ({ ...r, verdict: 'real' })) }] });
  assert.deepEqual(runs.map((r) => [r.reviewer, r.harness, r.billing, r.cost_usd]), [['gemini', 'agentic', 'credits', '2.000'], ['gemini_toolless', 'toolless', 'credits', '0.400']]);
  const found = findingRows({ pr: 1023, rounds: [{ head, ...data, findings: rows.map((r) => ({ ...r, verdict: 'real' })) }] });
  assert.deepEqual(found.map((f) => [f.finding_id, f.reviewer, f.overlap_ids]), [['G1', 'gemini', ['T1']], ['T1', 'gemini_toolless', ['G1']]]);
  assert.deepEqual(idParts('R1TS1'), { reviewer: 'gemini_toolless', kind: 'stray' });
  assert.deepEqual([BILLING[NAME], HARNESS[NAME], HARNESS.gemini], ['credits', 'toolless', 'agentic']);
  assert.ok(REVIEWER_KEYS.includes(NAME) && CAR_SETTINGS_REVIEWERS.includes(NAME));
});

test("a laptop run is a gemini_runs row of its own, and a run that did not review is said", () => {
  const key = runKey(1023, 'f'.repeat(40), '2026-10-15T10:00:00.000Z');
  assert.equal(key, `gemini-direct-1023-${'f'.repeat(12)}-${Date.parse('2026-10-15T10:00:00.000Z')}`);
  const row = runRow({ execution: key, payload: { kind: 'gemini-review', prLine: 'PR #1023: x', head: 'f'.repeat(40), model: MODEL, gate: 'PASS', attempts: 1, tokens: { input: 100, cached: 0, output: 10 }, costUsd: 0.25, seconds: 60 }, source: 'gemini-direct', finishedAt: '2026-10-15T10:01:00Z' });
  assert.deepEqual([row.execution, row.source, row.pr, row.cost_usd], [key, 'gemini-direct', 1023, 0.25]);
  assert.equal(noReview({ gate: 'PASS (no findings)' }), null);
  assert.match(noReview({ gate: 'FAIL (HTTP 429: quota)' }), /did not review: FAIL \(HTTP 429: quota\)/);
});

// protects: input is the prompt less its cached part, output everything after the prompt, thinking included
test('tokens and the URL', async () => {
  assert.deepEqual(tokensOf({ promptTokenCount: 1000, cachedContentTokenCount: 400, candidatesTokenCount: 50, thoughtsTokenCount: 450, totalTokenCount: 1500 }), { input: 600, cached: 400, output: 500, total: 1500, largestPrompt: 1000 });
  assert.equal(tokensOf(null), null);
  assert.equal(vertexUrl({ project: 'example-project', location: 'europe-central2', model: 'gemini-4-argon' }), 'https://europe-central2-aiplatform.googleapis.com/v1/projects/example-project/locations/europe-central2/publishers/google/models/gemini-4-argon:generateContent');
  assert.throws(() => vertexUrl({ project: 'example-project', model: '../x' }), /not a model name/);
  await assert.rejects(() => callVertex({ url: 'x', token: 't', body: {} }), /needs fetchImpl/);
});

test('the request outlives a slow answer, a late failure is not sent twice, and an unanswered request is no $0', async () => {
  const http = await import('node:http');
  const { nodeFetch, FAST_FAILURE_MS } = await import('../lib/direct.mjs');
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => setTimeout(() => res.writeHead(200, { 'content-type': 'application/json', 'retry-after': '7' }).end(JSON.stringify({ echo: JSON.parse(body), auth: req.headers.authorization })), 50));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const res = await nodeFetch(`http://127.0.0.1:${server.address().port}/x`, { method: 'POST', headers: { Authorization: 'Bearer t' }, body: JSON.stringify({ a: 'ż' }) });
    assert.deepEqual([res.ok, res.status, res.headers.get('Retry-After')], [true, 200, '7']);
    assert.deepEqual(JSON.parse(await res.text()), { echo: { a: 'ż' }, auth: 'Bearer t' });
    const controller = new AbortController();
    const pending = nodeFetch(`http://127.0.0.1:${server.address().port}/y`, { method: 'POST', body: '{}', signal: controller.signal });
    controller.abort();
    await assert.rejects(pending);
  } finally {
    server.close();
  }

  let clock = 0;
  const failing = (late) => {
    const calls = [];
    return { calls, fetchImpl: async () => { calls.push(1); clock += late ? FAST_FAILURE_MS + 1 : 10; throw new TypeError('fetch failed'); } };
  };
  const fast = failing(false);
  const quick = await callVertex({ url: 'u', token: 't', body: {}, fetchImpl: fast.fetchImpl, now: () => clock });
  assert.equal(fast.calls.length, 2);
  assert.match(quick.error, /^could not reach Vertex: fetch failed, after 2 attempts$/);
  const slow = failing(true);
  const late = await callVertex({ url: 'u', token: 't', body: {}, fetchImpl: slow.fetchImpl, now: () => clock });
  assert.equal(slow.calls.length, 1, 'a failure after 30 s may have been billed: not sent again');
  assert.equal(late.error, 'could not reach Vertex: fetch failed');

  const r = repo();
  const { result } = await review(r, { fetchImpl: failing(true).fetchImpl });
  assert.deepEqual([result.requestSent, result.tokens, result.costUsd], [true, null, undefined]);
  assert.equal(runRow({ execution: 'x', payload: result, source: 'gemini-direct' }).cost_usd, null);
  assert.equal(runRow({ execution: 'y', payload: { kind: 'gemini-review', gate: 'FAIL (refused)' }, source: 'gemini-direct' }).cost_usd, 0);
});

test("[2120-0021b0] the image holds everything review.mjs and entrypoint.sh's lib/comment.mjs load, the toolless path's modules included", () => {
  const here = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const list = copies();
  const seen = new Set();
  const walk = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const m of fs.readFileSync(file, 'utf8').matchAll(/^\s*(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]|^\s*import\s+['"]([^'"]+)['"]/gm)) {
      const spec = m[1] ?? m[2];
      if (spec.startsWith('node:')) continue;
      assert.ok(spec.startsWith('.'), `${path.basename(file)} imports the package ${spec}: the image installs none`);
      walk(path.resolve(path.dirname(file), spec));
    }
  };
  walk(path.join(here, 'review.mjs'));
  walk(path.join(here, 'lib', 'comment.mjs'));
  const rels = [...seen].map((f) => path.relative(CONTEXT, f));
  for (const reached of ['cloud-reviewer/lib/direct.mjs', 'cloud-reviewer/lib/deepseek.mjs', 'cloud-reviewer/codex-train.mjs', 'lib/prompts.mjs', 'lib/product.mjs', 'lib/version.mjs']) assert.ok(rels.includes(path.join(...reached.split('/'))), `the walk reached ${reached}`);
  for (const rel of rels) {
    assert.ok(!rel.startsWith('..'), `${rel} is outside rational-trains/, the build context: the image does not hold it`);
    assert.ok(copied(rel, list), `the Dockerfile does not copy ${rel}`);
  }
  for (const file of fs.readdirSync(PROMPTS_DIR, { recursive: true }).map(String).filter((f) => f.endsWith('.txt'))) assert.ok(copied(path.join('prompts', file), list), `the Dockerfile does not copy prompts/${file}`);
  assert.ok(copied('settings.defaults.conf', list), 'the Dockerfile does not copy the system defaults');
  assert.ok(copied('VERSION', list), "the Dockerfile does not copy VERSION, every verdict's rt_version");
  assert.match(fs.readFileSync(path.join(here, 'cloudbuild.yaml'), 'utf8'), /'-f', 'cloud-reviewer\/Dockerfile'/);
  assert.match(fs.readFileSync(path.join(here, 'deploy.sh'), 'utf8'), /^\s*gcloud builds submit "\$rt" --project/m);
});
