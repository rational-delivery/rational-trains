// Imported first: the made-up names, before the code it tests.
import { FAKE, REPO } from '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { METHODOLOGY_VERSION, methodologyVersion } from '../../lib/methodology.mjs';
import { imageLayout } from './image-layout.mjs';
import { reviewToolless } from '../lib/direct.mjs';
import { findingsOf, modelStats, renderCar } from '../car-report.mjs';
import { withEarlierRuns } from '../cloud-run.mjs';
import { NAME as TOOLLESS } from '../gemini-direct.mjs';
import { codexRun } from '../codex-run.mjs';
import { reviewPr as codexReviewPr } from '../codex-train.mjs';
import { reviewPr as deepseekReviewPr } from '../deepseek-train.mjs';
import { runTrain } from '../lib/train-run.mjs';
import { cleanWith } from '../lib/deepseek.mjs';
import { PATHS, reviewResult } from '../claude-pr.mjs';
import { findingRows, reviewRunRows } from '../../quality/reviews.mjs';
import { readTrainReviews, recordTrainReview, recordTrainVerdicts } from '../../quality/train-reviews.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { ingestInbox, lateColumnsOf } from '../../quality/ingest-inbox.mjs';
import { LATE_COLUMNS } from '../../quality/record.mjs';
import { envelope, fileName, SCHEMA_DIR } from '../../lib/result-file.mjs';
import { folderTransport, inbox } from '../../lib/inbox.mjs';

const V = METHODOLOGY_VERSION;
const AT = '2026-11-09T12:00:00.000Z';
const MODEL = 'gemini-3.1-pro-preview';
const KEY = ['sk', `${'fake'.repeat(8)}0797`].join('-');
const made = [];
const tmp = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
after(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const quietly = async (fn) => {
  const write = process.stderr.write;
  process.stderr.write = () => true;
  try {
    return await fn();
  } finally {
    process.stderr.write = write;
  }
};

function pr() {
  const cwd = tmp('method-797-repo-');
  git(cwd, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(cwd, 'a.js'), 'const rate = 1;\n');
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-q', '-m', 'base');
  const base = git(cwd, 'rev-parse', 'HEAD');
  git(cwd, 'checkout', '-q', '-b', 'feat/797');
  fs.writeFileSync(path.join(cwd, 'a.js'), 'const rate = latestRate ?? 0;\n');
  git(cwd, 'commit', '-qam', 'head');
  const head = git(cwd, 'rev-parse', 'HEAD');
  git(cwd, 'checkout', '-q', 'main');
  git(cwd, 'merge', '-q', '--no-ff', '-m', 'Merge pull request #797 from o/feat/797', 'feat/797');
  return { cwd, base, head, merge: git(cwd, 'rev-parse', 'HEAD') };
}

const FINDING = ['### [P2] A missing rate falls back to 0', 'File: a.js:1', 'Quote:', '```', 'const rate = latestRate ?? 0;', '```', 'Scenario: no rate -> every amount shows as 0.', 'Fix: return null.'].join('\n');

// protects: the Gemini job stamping every review null because its image lacks a method file
test("the Gemini job's image holds the whole method: it stamps the version the checkout does", () => {
  const img = imageLayout();
  try {
    assert.equal(methodologyVersion(), V);
    assert.equal(methodologyVersion(path.join(img.opt, 'rational-trains')), V);
  } finally {
    img.done();
  }
});

// protects: the agentic Gemini review's result written without the stamp it ran by
test("the agentic Gemini review's result carries its stamp", () => {
  const r = pr();
  git(r.cwd, 'checkout', '-q', 'feat/797');
  const bin = tmp('method-797-gemini-');
  const events = [
    { type: 'tool_use', tool_id: 't0', tool_name: 'read_file', parameters: { file_path: 'a.js' } },
    { type: 'tool_result', tool_id: 't0', status: 'success' },
    { type: 'message', role: 'assistant', content: 'NO FINDINGS', delta: true },
    { type: 'result', status: 'success', stats: { total_tokens: 30, input_tokens: 10, input: 10, cached: 0 } },
  ];
  const stream = events.map((e) => JSON.stringify(e)).join('\n') + '\n';
  fs.writeFileSync(path.join(bin, 'gemini'), `#!${process.execPath}\nif (process.argv.includes('--version')) { console.log('0.62.0'); process.exit(0); }\nprocess.stdin.resume(); process.stdin.on('end', () => process.stdout.write(${JSON.stringify(stream)}));\n`, { mode: 0o755 });
  const review = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'review.mjs');
  const run = spawnSync(process.execPath, [review, '--repo', r.cwd, '--base', r.base, '--head', 'HEAD', '--out', tmp('method-797-out-')], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` } });
  const result = JSON.parse(run.stdout.trim().split('\n').pop());
  assert.equal(result.gate, 'PASS (no findings)', run.stderr);
  assert.equal(result.methodologyVersion, V);
});

// protects: the toolless Gemini review's stamp lost on the way from its saved result to the car report's rows
test('the toolless Gemini review stamps its result, and the car report writes it into its run and its findings', async () => {
  const r = pr();
  const reply = JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: FINDING }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 1000, totalTokenCount: 1500 } });
  const result = await reviewToolless({ repo: r.cwd, base: r.base, head: r.head, prLine: 'PR #797: test', model: MODEL, project: FAKE.project, out: tmp('method-797-direct-'), getToken: async () => 'stand-in-token', fetchImpl: async () => new Response(reply), sleep: async () => {} });
  assert.equal(result.methodologyVersion, V);
  const saved = JSON.parse(JSON.stringify({ ...result, reviewer: TOOLLESS, pr: 797, billing: 'credits' }));
  const rows = findingsOf({ gemini_toolless: saved });
  assert.equal(rows.length, 1, saved.gate);
  const body = renderCar({ pr: 797, head: r.head, tests: null, gemini_toolless: saved, rows, version: null });
  const data = JSON.parse(body.match(/<!-- car-report-data (\{.*\}) -->/)[1]);
  const rounds = [{ head: r.head, ...data, findings: rows.map((f) => ({ ...f, verdict: 'real' })) }];
  assert.deepEqual(reviewRunRows({ pr: 797, rounds, recordedAt: AT }).map((x) => [x.reviewer, x.methodology_version]), [[TOOLLESS, V]]);
  assert.deepEqual(findingRows({ pr: 797, rounds, recordedAt: AT }).map((x) => [x.finding_id, x.methodology_version]), [['T1', V]]);
});

// protects: a rerun on one head writing its stamp over the earlier executions', or giving an unstamped one a stamp
test("Gemini reruns on one head: each execution keeps its own stamp, a legacy one null, and a second collection changes none", () => {
  const head = 'b'.repeat(40);
  const legacy = { execution: 'e0', head, model: MODEL, costUsd: 1 };
  const one = withEarlierRuns(JSON.stringify({ execution: 'e1', head, model: MODEL, costUsd: 2, methodologyVersion: '1' }), legacy);
  const two = withEarlierRuns(JSON.stringify({ execution: 'e2', head, model: MODEL, costUsd: 3, methodologyVersion: '2' }), JSON.parse(one));
  const again = withEarlierRuns(JSON.stringify({ execution: 'e2', head, model: MODEL, costUsd: 3, methodologyVersion: '2' }), JSON.parse(two));
  for (const line of [two, again]) {
    const kept = JSON.parse(line);
    assert.deepEqual(kept.earlierRuns.map((x) => [x.execution, x.methodologyVersion ?? null]), [['e0', null], ['e1', '1']]);
    assert.equal(kept.methodologyVersion, '2');
    assert.equal(kept.headCostUsd, 6);
  }
  assert.equal(modelStats(JSON.parse(again), [], 'Gemini').methodologyVersion, '2', "the row is the newest execution's, whose findings it holds");
  assert.ok(!('methodologyVersion' in modelStats(legacy, [], 'Gemini')));
});

const CODEX = String.raw`
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.readFileSync(0, 'utf8');
fs.writeFileSync(args[args.indexOf('-o') + 1], 'NO FINDINGS');
process.stdout.write(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 0, output_tokens: 10 } }) + '\n');
`;
const RATES = { 'gpt-6.1-sol': { input: 2, cached_input: 0.1, cache_write: 2.5, output: 10 } };
const PLAN = Object.freeze({ kind: 'chatgpt', billing: 'subscription' });

async function withCodex(fn) {
  const bin = tmp('method-797-codex-');
  fs.writeFileSync(path.join(bin, 'codex'), `#!${process.execPath}\n${CODEX}`, { mode: 0o755 });
  const before = { PATH: process.env.PATH, OPENAI_API_KEY: process.env.OPENAI_API_KEY };
  process.env.PATH = `${bin}${path.delimiter}${before.PATH}`;
  delete process.env.OPENAI_API_KEY;
  try {
    return await quietly(fn);
  } finally {
    process.env.PATH = before.PATH;
    if (before.OPENAI_API_KEY !== undefined) process.env.OPENAI_API_KEY = before.OPENAI_API_KEY;
  }
}

// protects: the ad-hoc Codex review's row losing the method its caller built the prompt with, or a grill's guessing one
test("the ad-hoc Codex run persists the stamp its caller gives, and a grill's or a stdin prompt's row stays NULL", async () => {
  const r = pr();
  const sent = [];
  const run = (o) => withCodex(() => codexRun({ prompt: 'review it', cwd: r.cwd, model: 'gpt-6.1-sol', out: tmp('method-797-run-'), login: PLAN, rates: RATES, notice: async () => true, recordImpl: async (tables) => (sent.push(tables), { ok: true, written: {} }), ...o }));
  const built = await run({ source: 'review', methodologyVersion: V });
  await run({ source: 'review' });
  await run({ source: 'grill', train: 793 });
  assert.equal(built.row.methodology_version, V);
  const rows = sent.map((t) => t.review_runs[0]);
  assert.deepEqual(rows.map((x) => x.methodology_version ?? null), [V, null, null]);
  const db = fixtureJournal({ rows: { review_runs: rows } });
  const read = db.query('SELECT source, methodology_version FROM review_runs ORDER BY train_run_at');
  db.close();
  assert.deepEqual(read.map((x) => [x.source, x.methodology_version]), [['review', V], ['review', null], ['grill', null]]);
});

const stream = (cwd, answer) =>
  [
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't0', name: 'Read', input: { file_path: path.join(cwd, 'a.js') } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't0' }] } },
    { type: 'result', subtype: 'success', is_error: false, result: answer, num_turns: 2, total_cost_usd: 0.1, usage: { input_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 5 } },
  ]
    .map((l) => JSON.stringify(l))
    .join('\n');

// protects: a train-level brief, or a per-car Codex review through the same brief, run without its stamp
test('every train-level brief stamps its result: the Claude-family brief and the Codex brief', async () => {
  const r = pr();
  const train = [{ pr: 797, merge: r.merge, title: 'feat: a rate' }];
  const fake = async (prompt, o) => ({ code: 0, signal: null, error: null, stderr: '', stdout: stream(o.cwd, FINDING) });
  const claudeFamily = await quietly(() => runTrain({ repo: r.cwd, to: r.merge, train, out: tmp('method-797-ds-'), parallel: 1, review: (t, ctx) => deepseekReviewPr(t, ctx, { run: fake }), extra: { key: KEY, alias: PATHS.deepseek.model, served: 'deepseek-v4-pro', effort: 'high', timeoutMs: 1000, rates: null, clean: cleanWith(KEY) } }));
  const codex = await withCodex(() => runTrain({ repo: r.cwd, to: r.merge, train, out: tmp('method-797-cx-'), parallel: 1, review: codexReviewPr, extra: { model: 'gpt-6.1-sol', effort: 'high', timeoutMs: 30_000, rates: RATES, login: PLAN } }));
  assert.deepEqual([...claudeFamily, ...codex].map((x) => x.methodologyVersion), [V, V]);
  assert.equal(claudeFamily[0].kept.length, 1, claudeFamily[0].gate);
});

const result = (o) => ({ pr: 797, merge: 'c'.repeat(40), title: 't', gate: 'FAIL (1 finding)', kept: [{ severity: 'P2', title: 'a rate', where: 'a.js:1' }], dropped: [], stray: [], readable: 1, changedRead: 1, seconds: 60, usage: { input: 10, cached: 0, output: 2 }, costUsd: 0.1, ...o });
const stamps = (rows) => rows.map((x) => x.methodology_version ?? null);

// protects: a train-level run's stamp lost in its record, or rewritten when a verdict rebuilds every run's rows
test("the train record keeps each run's stamp through a verdict's rebuild; a legacy run stays null", async () => {
  const file = path.join(tmp('method-797-train-'), 'train-793.json');
  const sent = [];
  const recordImpl = async (tables) => (sent.push(tables), { ok: true, written: {} });
  const common = { train: 793, reviewer: 'deepseek_agentic', model: 'deepseek-v4-pro', effort: 'high', to: 'c'.repeat(40), source: 'deepseek-train', file, recordImpl, warn: () => {} };
  await recordTrainReview({ ...common, results: [result({})], runAt: '2026-11-08T10:00:00.000Z' });
  const stamped = await recordTrainReview({ ...common, results: [result({ methodologyVersion: V })], runAt: '2026-11-09T10:00:00.000Z' });
  assert.deepEqual([stamps(sent[1].review_runs), stamps(sent[1].findings)], [[null, V], [null, V]]);
  assert.deepEqual(readTrainReviews(793, { file }).runs.map((run) => run.prs[0].methodologyVersion), [null, V]);
  await recordTrainVerdicts({ train: 793, given: [[stamped.run.findings[0].id, { verdict: 'real', note: '' }]], file, recordImpl });
  const rebuilt = sent.at(-1);
  assert.deepEqual([stamps(rebuilt.review_runs), stamps(rebuilt.findings)], [[null, V], [null, V]]);
  assert.ok(!('methodology_version' in rebuilt.review_runs[0]), 'a legacy run writes no column');
  assert.deepEqual(rebuilt.findings.map((x) => x.verdict), ['pending', 'real']);
});

// protects: the Claude inbox envelope written without its run's stamp
test("the Claude inbox envelope carries the run's stamp, and an unstamped run's none", () => {
  const summary = { reviewer: 'sonnet', pr: 797, head: 'd'.repeat(40), model: 'claude-sonnet-5-5', effort: 'high', gate: 'PASS', kept: [], dropped: [], changedRead: 1, readable: 1, seconds: 60, costUsd: 0.1, harness: 'agentic', usage: { input: 1, cached: 0, output: 1 } };
  const now = new Date(AT);
  assert.equal(reviewResult({ ...summary, methodologyVersion: V }, { repo: REPO, now, version: '0.7.21' }).rows.review_runs[0].methodology_version, V);
  assert.ok(!('methodology_version' in reviewResult(summary, { repo: REPO, now, version: '0.7.21' }).rows.review_runs[0]));
});

function warehouse(missing, { said = (c) => `no such field: ${c}.` } = {}) {
  const inserts = [];
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    const table = /\/tables\/([a-z_]+)(\/insertAll)?$/.exec(u);
    if ((init.method ?? 'GET') === 'GET' && table) return Response.json({ schema: { fields: JSON.parse(fs.readFileSync(path.join(SCHEMA_DIR, `${table[1]}.json`), 'utf8')) } });
    if (table?.[2]) {
      const sent = JSON.parse(String(init.body)).rows;
      const gone = [missing].flat().find((c) => sent.some((x) => c in x.json));
      const bad = sent.findIndex((x) => gone in x.json);
      if (bad >= 0) return Response.json({ insertErrors: [{ index: bad, errors: [{ reason: 'invalid', location: gone, debugInfo: '', message: said(gone) }] }] });
      inserts.push({ table: table[1], rows: sent.map((x) => x.json) });
      return Response.json({});
    }
    if (u.endsWith('/queries')) return Response.json({ jobComplete: true, schema: { fields: [{ name: 'file' }, { name: 'outcome' }] }, rows: [] });
    throw new Error(`not a call the station makes: ${u}`);
  };
  return { fetchImpl, inserts };
}

// protects: an envelope with a late column refused whole, or stopping the station, before the owner's schema step
test('the inbox takes a file whose table lacks a late column without that column, and says so in its ledger row', async () => {
  const file = envelope({ kind: 'car-result', repo: REPO, subject: { car: 797, pr: 1 }, rows: { car_events: [{ event_id: 'handed_back:1', recorded_at: AT, source: 'car-result', ts: AT, stage: 'handed_back', pr: 1, detail: 'ready' }] }, producer: 'car-result.mjs', version: '0.7.21', now: new Date(AT) });
  const take = async (late) => {
    const box = inbox(folderTransport(tmp('method-797-inbox-')), { warn: () => {} });
    await box.put(file);
    const w = warehouse('detail');
    const s = await ingestInbox({ box, max: 5, token: () => 't', fetchImpl: w.fetchImpl, cfg: { deployment: null, repo: REPO }, now: () => new Date(AT), late });
    return { s, w };
  };
  const { s, w } = await take({ car_events: ['detail'] });
  assert.deepEqual([s.appended, s.rejected.length, s.stopped], [1, 0, null]);
  const events = w.inserts.find((i) => i.table === 'car_events').rows;
  assert.deepEqual([events.length, 'detail' in events[0]], [1, false]);
  const ledger = w.inserts.find((i) => i.table === 'inbox_ledger').rows[0];
  assert.match(ledger.reason, /^taken without car_events\.detail, which the journal has no column for yet \(bash rational-trains\/quality\/setup\.sh --tables adds it\)$/);
  const strict = await take({});
  assert.equal(strict.s.appended, 0, 'a column that is not late is no reason to drop it');
  assert.deepEqual([strict.s.stopped, strict.s.waiting], [null, [`${fileName(file)} (car_events.detail)`]], 'it waits whole for the tables step, the run goes on (#2524)');
  assert.deepEqual(lateColumnsOf(new Error('review_runs: row 0 refused: no such field: methodology_version.'), 'review_runs', [{ methodology_version: '1' }]), ['methodology_version']);
  assert.deepEqual(lateColumnsOf(new Error('review_runs: no such field: x (an earlier request wrote the first 500 of 900 rows)'), 'review_runs', [{ methodology_version: '1' }]), [], 'never after part of the write landed');
  assert.ok(LATE_COLUMNS.review_runs.includes('methodology_version') && LATE_COLUMNS.findings.includes('methodology_version'));
});

// protects: a refusal of one late column dropping the others the table has, or a second refusal rejecting the file (#866)
test('#866 the inbox drops only the late column each refusal names, by its message or its location alone', async () => {
  const file = envelope({ kind: 'car-result', repo: REPO, subject: { car: 866, pr: 2 }, rows: { car_events: [{ event_id: 'handed_back:2', recorded_at: AT, source: 'car-result', ts: AT, stage: 'handed_back', pr: 2, detail: 'ready' }] }, producer: 'car-result.mjs', version: '0.7.21', now: new Date(AT) });
  for (const said of [undefined, () => 'no such field.']) {
    const box = inbox(folderTransport(tmp('car-866-inbox-')), { warn: () => {} });
    await box.put(file);
    const w = warehouse(['detail', 'stage'], { said });
    const s = await ingestInbox({ box, max: 5, token: () => 't', fetchImpl: w.fetchImpl, cfg: { deployment: null, repo: REPO }, now: () => new Date(AT), late: { car_events: ['detail', 'stage', 'pr'] } });
    assert.deepEqual([s.appended, s.rejected.length, s.stopped], [1, 0, null]);
    const [event] = w.inserts.find((i) => i.table === 'car_events').rows;
    assert.deepEqual(['detail' in event, 'stage' in event, event.pr], [false, false, 2]);
    assert.match(w.inserts.find((i) => i.table === 'inbox_ledger').rows[0].reason, /^taken without car_events\.detail, car_events\.stage, which/);
  }
  assert.deepEqual(lateColumnsOf(new Error('review_runs: row 0 refused: no such field.'), 'review_runs', [{ fallback: 1, plan_cost_usd: 2 }]), ['fallback', 'plan_cost_usd'], 'every late column only when the refusal names none');
});
