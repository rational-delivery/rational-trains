// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { REVIEWERS_CASE, REVIEWER_COLUMNS, reviewersSql, reviewersWant, reviewerRow, reviewerSorted, reviewerInvariantsSql } from '../../quality/check-views.mjs';
import { renderHistory } from '../../quality/summary.mjs';
import { GEMINI_RATES, costOf, discountOn, listPrice, zoneDay } from '../lib/gemini-rates.mjs';
import { CODEX_MODEL, costOf as codexCostOf, rateWarning } from '../codex-train.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { standIn } from '../../ci/test/fixtures/bigquery-tables.mjs';
import { SEED } from '../../quality/policy-moments.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const quality = path.resolve(here, '../../quality');
const view = (name) => fs.readFileSync(path.join(quality, 'views', `${name}.sql`), 'utf8');
const sql = Object.fromEntries(['reviewer_discounts', 'review_runs_facts', 'v_reviewer_stats', 'v_reviewer_daily'].map((n) => [n, view(n)]));
const figures = (text) => text.match(/-- reviewer-figures:[^\n]*\n([\s\S]*?)\n\s*-- reviewer-figures end/)?.[1] ?? null;

test('the train view and the daily view serve the same figures, per reviewer and model', () => {
  const [stats, daily] = [figures(sql.v_reviewer_stats), figures(sql.v_reviewer_daily)];
  assert.ok(stats && stats.length > 500, 'v_reviewer_stats marks its figures');
  assert.equal(daily, stats, 'the figures differ between v_reviewer_stats and v_reviewer_daily');
  for (const column of ['cost_per_real', 'unique_real', 'unique_real_critical', 'unique_real_p1', 'unique_real_p2', 'cost_per_unique_p1', 'cost_per_unique_p2', 'cost_effective_usd', 'discount_until', 'effort', 'cost_usd']) {
    assert.match(stats, new RegExp(`\\bAS ${column}\\b`), `${column} is not served`);
  }
  assert.match(sql.v_reviewer_stats, /GROUP BY repo, train_issue, reviewer, model\s*$/);
  assert.match(sql.v_reviewer_daily, /GROUP BY repo, day, reviewer, model\s*$/);
  for (const text of [sql.v_reviewer_stats, sql.v_reviewer_daily]) {
    assert.match(text, /FROM `\{\{project\}\}\.\{\{dataset\}\}\.review_runs_facts`/);
    assert.doesNotMatch(text.replace(/^--.*$/gm, ''), /review_runs_latest|findings_latest/);
  }
});

test('every cost per finding is a SAFE_DIVIDE over the priced reviews only', () => {
  const block = figures(sql.v_reviewer_stats);
  for (const [column, of] of [['cost_per_real', 'verified_real'], ['cost_per_unique_p1', 'unique_real_p1'], ['cost_per_unique_p2', 'unique_real_p2']]) {
    assert.ok(block.includes(`SAFE_DIVIDE(SUM(IF(verified_real IS NULL, NULL, cost_usd)), SUM(IF(cost_usd IS NULL, NULL, ${of}))) AS ${column}`), `${column} is not the safe quotient over priced, judged reviews`);
  }
  assert.doesNotMatch(block, /SAFE_DIVIDE\(SUM\(cost_effective_usd\)/);
  assert.doesNotMatch(block.replace(/SAFE_DIVIDE/g, ''), /\bDIVIDE\b|[^-]\s\/\s(?!60\b)/);
});

test('reviewer_discounts.sql carries exactly the discounts gemini-rates.mjs records', () => {
  const rows = [...sql.reviewer_discounts.matchAll(/STRUCT\(\s*'([^']+)' AS name,\s*'([^']+)' AS reviewer,\s*'([^']+)' AS model,\s*NUMERIC '([^']+)' AS factor,\s*(?:CAST\(NULL AS DATE\)|DATE '([^']+)') AS valid_from,\s*DATE '([^']+)' AS valid_until\s*\)/g)].map((m) => ({ name: m[1], reviewer: m[2], model: m[3], factor: Number(m[4]), from: m[5] ?? null, until: m[6] }));
  assert.equal(rows.length, (sql.reviewer_discounts.match(/STRUCT\(/g) ?? []).length, 'a row of the view is in a shape this test cannot read');
  assert.deepEqual(rows, GEMINI_RATES.discounts.map(({ name, reviewer, model, factor, from, until }) => ({ name, reviewer, model, factor, from, until })));
  for (const d of GEMINI_RATES.discounts) {
    assert.match(d.read, /^\d{4}-\d{2}-\d{2}$/, `${d.name} has no day it was read`);
    assert.ok(d.source.length > 20, `${d.name} has no source`);
    assert.ok(d.until, `${d.name} has no last day`);
    assert.ok(listPrice(d.model), `${d.name} is on a model with no list price`);
  }
});

test('the list price is never discounted; a discount applies beside it, on its own days only', () => {
  const tokens = { input: 1_000_000, cached: 1_000_000, output: 1_000_000 };
  const model = 'gemini-3.1-pro-preview';
  // The price review.mjs has always charged: $2 input, $0.20 cached, $12 output per million.
  assert.deepEqual(costOf({ input: 2_038_000, cached: 4_119_000, output: 269_000 }, model, '2026-10-06T12:00:00Z', { models: GEMINI_RATES.models, discounts: [] }), { costUsd: 8.128, costEffectiveUsd: 8.128, discount: null, tier: 'assumed' });
  assert.deepEqual(GEMINI_RATES.discounts.filter((d) => d.from).map((d) => d.model), ['gemini-4-argon'], 'a discount changed: this test and docs/designs/quality-metrics.md both say which one is in force');
  for (const at of ['2026-10-13T10:00:00Z', '2026-12-31T10:00:00Z', '2027-01-01T10:00:00Z']) assert.deepEqual(costOf(tokens, model, at), { costUsd: 14.2, costEffectiveUsd: 14.2, discount: null, tier: 'assumed' });
  // The same discount put in force: half to the end of its last day in Warsaw, the list price after.
  const inForce = { ...GEMINI_RATES, discounts: [{ ...GEMINI_RATES.discounts[0], from: '2026-10-14' }] };
  assert.equal(discountOn(model, '2026-10-13T21:59:59Z', inForce), null, 'the day before its first');
  assert.deepEqual(costOf(tokens, model, '2026-10-13T22:00:00Z', inForce), { costUsd: 14.2, costEffectiveUsd: 7.1, discount: { name: 'gemini-3.1-pro-50-off-2026', factor: 0.5, until: '2026-12-31' }, tier: 'assumed' }, 'midnight in Warsaw is 22:00 UTC in summer');
  assert.equal(costOf(tokens, model, '2026-12-31T22:59:59Z', inForce).costEffectiveUsd, 7.1, 'its last day, to the last second in Warsaw (winter: UTC+1)');
  assert.deepEqual(costOf(tokens, model, '2026-12-31T23:00:00Z', inForce), { costUsd: 14.2, costEffectiveUsd: 14.2, discount: null, tier: 'assumed' }, '1 January 2027 in Warsaw: the list price, with no code change');
  const two = { ...inForce, discounts: [...inForce.discounts, { name: 'smaller', model, factor: 0.8, from: '2026-10-14', until: '2026-10-20' }, { name: 'other', model: 'gemini-other', factor: 0.1, from: '2026-10-01', until: '2026-12-31' }] };
  assert.equal(discountOn(model, '2026-10-15T10:00:00Z', two).name, 'gemini-3.1-pro-50-off-2026');
  assert.deepEqual(costOf(tokens, 'gemini-unknown', '2026-10-15T10:00:00Z'), { costUsd: null, costEffectiveUsd: null, discount: null, tier: null });
  assert.equal(zoneDay('2026-10-20T22:30:00Z'), '2026-10-21');
  assert.equal(zoneDay('2026-10-20T22:30:00Z', 'UTC'), '2026-10-20');
  assert.equal(zoneDay('not a date'), null);
});

test("the reviewer fixtures run the views' own SQL on fixture rows only", () => {
  for (const name of ['v_reviewer_stats', 'v_reviewer_daily']) {
    const query = reviewersSql(sql, name);
    assert.ok(!query.includes('{{project}}.{{dataset}}'), `${name}: a production view is still read`);
    assert.ok(!/CREATE OR REPLACE VIEW/.test(query));
    assert.ok(query.includes('SAFE_DIVIDE(SUM(IF(verified_real IS NULL, NULL, cost_usd)), SUM(IF(cost_usd IS NULL, NULL, unique_real_p1))) AS cost_per_unique_p1'));
    assert.ok(query.includes("AND other.verdict != 'false'"));
    const want = reviewersWant(name);
    for (const row of want) assert.deepEqual(Object.keys(row).slice(1), REVIEWER_COLUMNS);
    assert.deepEqual(reviewerRow(Object.fromEntries(Object.entries(want[0]).map(([k, v]) => [k, v == null ? null : String(v)])), name), want[0]);
    assert.deepEqual(reviewerSorted([...want].reverse()), reviewerSorted(want));
    assert.ok(reviewerInvariantsSql(name).includes(`\`{{project}}.{{dataset}}.${name}\``));
  }
  const stats = reviewersWant('v_reviewer_stats');
  const daily = reviewersWant('v_reviewer_daily');
  const row = (rows, key, series) => rows.find((r) => Object.values(r)[0] === key && r.series === series);
  assert.deepEqual([row(stats, 9002, 'codex close-out · gpt-6-sol').unique_real_p1, row(stats, 9002, 'codex close-out · gpt-6.1-sol').cost_per_unique_p2], [null, null]);
  assert.equal(row(stats, 9002, 'sonnet · claude-sonnet-5-5').cost_per_real, null);
  assert.equal(row(daily, '2026-10-21', 'deepseek · deepseek-v4-pro').late_landings, 1);
  assert.deepEqual([row(daily, '2026-10-21', 'gemini · gemini-3.1-pro-preview').cost_usd, row(daily, '2026-10-21', 'gemini · gemini-3.1-pro-preview').cost_effective_usd, row(daily, '2026-10-22', 'gemini · gemini-3.1-pro-preview').cost_effective_usd], [4, 2, 3]);
  for (const column of ['reviews', 'verified_real', 'unique_real', 'unique_real_critical', 'unique_real_p1', 'unique_real_p2', 'unique_real_alone', 'unique_unknown', 'cost_usd', 'cost_effective_usd', 'late_landings']) {
    const total = (rows) => Math.round(rows.reduce((s, r) => s + (r[column] ?? 0), 0) * 1e4) / 1e4;
    assert.equal(total(daily), total(stats), `${column} adds up differently by day and by train`);
  }
  // The fixture's stale finding and its false neighbour are there: without them two rules go unchecked.
  assert.ok(REVIEWERS_CASE.findings.some((f) => f.recorded_at < REVIEWERS_CASE.runs[0].recorded_at));
  assert.ok(REVIEWERS_CASE.findings.some((f) => f.verdict === 'false' && f.overlap_ids.length));
});

test("Codex's default model is gpt-6.1-sol in both scripts, and a model with no rate is said", () => {
  assert.equal(CODEX_MODEL, 'gpt-6.1-sol');
  for (const file of ['codex-pr.mjs', 'codex-train.mjs']) {
    const text = fs.readFileSync(path.resolve(here, '..', file), 'utf8');
    assert.match(text, /model: \{ type: 'string', default: CODEX_MODEL \}/, `${file} does not default to CODEX_MODEL`);
    assert.doesNotMatch(text, /default: 'gpt-/, `${file} names a model of its own`);
  }
  const rates = { 'gpt-6-sol': { input: 2, cached_input: 0.2, cache_write: 2.5, output: 10 }, 'gpt-6.1-sol': { input: 2, cached_input: 0.1, cache_write: 2.5, output: 10 } };
  assert.equal(rateWarning(CODEX_MODEL, rates), null);
  assert.equal(rateWarning(CODEX_MODEL, null), null, 'the catalog prices it with no file of the operator');
  assert.match(String(rateWarning('gpt-9', rates)), /no rate for gpt-9 \(no entry in quality\/rates\/catalog\.json; ~\/\.config\/codex-rates\.json does not name it\): this run's tokens are recorded, its cost is not/);
  assert.match(String(rateWarning('gpt-9', null)), /codex-rates\.json is missing or unreadable\)/);
  const usage = { input: 1e6, cached: 5e5, cacheWrite: 1e5, output: 1e4 };
  assert.equal(codexCostOf(usage, 'gpt-6-sol', rates), 1.25);
  assert.equal(codexCostOf(usage, 'gpt-6.1-sol', rates), 1.2);
  assert.equal(codexCostOf(usage, 'gpt-6.1-sol', { 'gpt-6-sol': rates['gpt-6-sol'] }), null);
});

function fakeBq(/** @type {Record<string, any[]>} */ rows = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-bq-'));
  const log = path.join(dir, 'calls.log');
  fs.writeFileSync(path.join(dir, 'bq'), '#!/usr/bin/env bash\necho "$*" >> "$BQ_LOG"\n', { mode: 0o755 });
  const run = (...args) => {
    const journal = standIn(fs.mkdtempSync(path.join(dir, 'journal-')), { tables: {}, rows: structuredClone(rows) });
    const r = spawnSync('bash', [path.join(quality, 'setup.sh'), ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...journal.env, PATH: `${dir}:${process.env.PATH}`, BQ_LOG: log } });
    const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : [];
    fs.rmSync(log, { force: true });
    return { status: r.status, out: r.stdout, calls, views: journal.made(), asked: journal.requests(), rows: journal.rows() };
  };
  return { run, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('setup.sh --views creates the named views in dependency order and touches no table', () => {
  const bq = fakeBq();
  try {
    const some = bq.run('--views', 'v_reviewer_daily', 'v_reviewer_stats', 'review_runs_facts', 'reviewer_discounts');
    assert.equal(some.status, 0, some.out);
    assert.deepEqual(some.views, ['reviewer_discounts', 'review_runs_facts', 'v_reviewer_stats', 'v_reviewer_daily']);
    assert.equal(some.calls.length, 1, 'bq shows the dataset, and makes nothing');
    assert.ok(some.asked.every((q) => q.method === 'GET' || q.body?.view), `a table was touched: ${JSON.stringify(some.asked)}`);
    assert.doesNotMatch(some.out, /table/);

    const all = bq.run('--views');
    assert.equal(all.status, 0, all.out);
    const views = fs.readdirSync(path.join(quality, 'views')).filter((f) => f.endsWith('.sql')).length;
    assert.equal(all.views.length, views);
    assert.ok(all.calls.every((c) => !/\b(mk|update)\b/.test(c)));

    const typo = bq.run('--views', 'v_reviewer_dayly');
    assert.equal(typo.status, 2);
    assert.match(typo.out, /FAIL {2}no view v_reviewer_dayly/);
    assert.deepEqual([typo.calls, typo.asked], [[], []], 'bq was called before the name was checked');
    assert.equal(bq.run('--tables', 'review_runs').status, 2, '--tables takes no names');

    const whole = bq.run();
    assert.equal(whole.status, 0, whole.out);
    assert.ok(whole.calls.some((c) => /\bupdate\b/.test(c)));
    assert.equal(whole.views.length, views);
  } finally {
    bq.done();
  }
});

test('setup.sh --tables looks after the tables and creates no view', () => {
  const bq = fakeBq();
  try {
    const tables = bq.run('--tables');
    assert.equal(tables.status, 0, tables.out);
    const made = fs.readdirSync(path.join(quality, 'schema')).filter((f) => f.endsWith('.json')).length;
    assert.deepEqual(tables.asked.filter((q) => q.body?.view), [], 'a view was created');
    assert.match(tables.out, /OK {4}the policy moments: none written, no train of its own recorded before /);
    assert.equal(tables.calls.filter((c) => /\bupdate\b/.test(c)).length, made);
    assert.ok(tables.calls.some((c) => /review_runs\.json/.test(c) && /\bupdate\b/.test(c)));
    assert.doesNotMatch(tables.out, /OK {4}view /);
  } finally {
    bq.done();
  }
});

// protects: a journal older than the first deployment's rulings left with none by setup.sh, its scorecard read as if never ruled
test('[1986-59a195] setup.sh --tables writes the first deployment\'s rulings to a journal whose first train predates them', () => {
  const bq = fakeBq({ trains: [{ train_issue: 1, recorded_at: '2026-09-01T10:00:00.000Z' }] });
  try {
    const first = bq.run('--tables');
    assert.equal(first.status, 0, first.out);
    assert.match(first.out, /OK {4}the policy moments: the first deployment's rulings written, its first train was recorded at 2026-09-01/);
    assert.deepEqual(first.rows.policy_moments.map((r) => r.moment).sort(), Object.keys(SEED).sort());
    assert.ok(first.rows.policy_moments.every((r) => r.source === 'seed'));
  } finally {
    bq.done();
  }
});

test('setup.sh --views creates every named view when the names outlast a pipe (#929)', () => {
  const bq = fakeBq();
  try {
    // A pipe holds 64 KiB and grep takes at most a pipe's worth in one read: with more names than two pipes hold, a
    // writer is still writing when a reader that stops at its match leaves.
    const four = ['v_reviewer_daily', 'v_reviewer_stats', 'review_runs_facts', 'reviewer_discounts'];
    const names = Array.from({ length: 16000 }, (_, i) => four[i % four.length]);
    assert.ok(names.join('\n').length > 4 * 65536, 'the names no longer outlast a pipe: this test would pass on a pipe again');
    const long = bq.run('--views', ...names);
    assert.equal(long.status, 0, long.out);
    assert.deepEqual(long.views, ['reviewer_discounts', 'review_runs_facts', 'v_reviewer_stats', 'v_reviewer_daily']);
    assert.equal(long.calls.length, 1);
    assert.doesNotMatch(long.out, /FAIL|table/);
  } finally {
    bq.done();
  }
});

function shellScripts() {
  const root = productRoot();
  const found = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (entry.name.endsWith('.sh')) found.push(path.relative(root, file));
    }
  };
  for (const dir of [systemRoot(), path.join(root, 'services'), path.join(root, 'tools')].filter((d) => fs.existsSync(d))) walk(dir);
  return { root, found: found.sort() };
}

test('no shell script under pipefail ends a pipe in grep -q (#929)', () => {
  const { root, found } = shellScripts();
  assert.ok(found.includes(`${systemPrefix()}quality/setup.sh`) && found.includes(`${systemPrefix()}ci/cloud-test.sh`) && found.length >= 10, `the scripts were not found: ${found.join(', ')}`);
  // `a | grep -q b`, never `a || grep -q b file`. Read a line at a time: a
  // pipe broken over two lines is not seen.
  const shape = /(?<!\|)\|(?!\|)\s*[ef]?grep\s+(?:-\S+\s+)*-[a-zA-Z]*q/;
  for (const [line, want] of [['if ! printf \'%s\\n\' "${only[@]}" | grep -qxF -- "$view"; then continue; fi', true], ['ps | grep -E -q x', true], ['if [ -d "$2" ] || grep -q "\\"$3\\"" package.json; then', false], ['grep -c x file | tail -1', false]]) {
    assert.equal(shape.test(line), want, line);
  }
  const hits = [];
  for (const file of found) {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    if (!/^\s*set -[a-z]*o pipefail\b/m.test(text)) continue;
    text.split('\n').forEach((line, i) => {
      if (!/^\s*#/.test(line) && shape.test(line)) hits.push(`${file}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(hits, [], 'a pipe that ends in grep -q under pipefail: pick with a `case`, a here-string or a file instead');
});

test('the history shows one row per reviewer and model, with the cost per finding', () => {
  const base = { cars: '7', kept: '9', changed_files_read_share: '0.9', review_minutes: '30', cost_unknown: '0' };
  const body = renderHistory({
    reviewers: [
      { ...base, train_issue: '700', reviewer: 'codex close-out', model: 'gpt-6.1-sol', verified_real: null, verified_false: null, precision: null, unique_real_p1: null, unique_real_p2: null, cost_usd: '3.5', cost_per_real: null, cost_per_unique_p1: null, cost_per_unique_p2: null },
      { ...base, train_issue: '700', reviewer: 'codex close-out', model: 'gpt-6-sol', verified_real: null, verified_false: null, precision: null, unique_real_p1: null, unique_real_p2: null, cost_usd: '0.5', cost_per_real: null, cost_per_unique_p1: null, cost_per_unique_p2: null },
      { ...base, train_issue: '700', reviewer: 'sonnet', model: 'claude-sonnet-5-5', verified_real: '8', verified_false: '1', precision: '0.888', unique_real_p1: '1', unique_real_p2: '5', unique_unknown: '2', cost_usd: '8', cost_unknown: '1', cost_per_real: '1', cost_per_unique_p1: '8', cost_per_unique_p2: '1.6' },
      { ...base, train_issue: '699', reviewer: 'gemini', verified_real: '3', verified_false: '1', precision: '0.75', cost_usd: '4' },
    ],
    updated: '2026-10-13T10:00:00Z',
  });
  const rows = body.split('\n').filter((l) => /^\| #(700|699) \|/.test(l));
  assert.deepEqual(rows, [
    '| #700 | codex close-out | gpt-6-sol | 7 | 9 | – | – | – | – | 90% | 30 | $0.50 | – | – | – |',
    '| #700 | codex close-out | gpt-6.1-sol | 7 | 9 | – | – | – | – | 90% | 30 | $3.50 | – | – | – |',
    '| #700 | Sonnet | claude-sonnet-5-5 | 7 | 9 | 8 | 1 | █████████ 89% | 1 / 5 + 2 unknown | 90% | 30 | $8.00 + 1 unknown | $1.00 | $8.00 | $1.60 |',
    '| #699 | Gemini | – | 7 | 9 | 3 | 1 | ████████ 75% | – | 90% | 30 | $4.00 | – | – | – |',
  ]);
  assert.ok(!/\bnull\b|undefined/.test(rows.join('\n')));
  assert.match(body, /\| train \| reviewer \| model \| cars \| kept \| real \| false \| precision \| unique P1 \/ P2 \|/);
});
