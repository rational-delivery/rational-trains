import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ago, bqIso, bqMs, EPOCH_SECONDS, minSec, utcMinute } from '../../lib/time.mjs';
import * as R from '../../lib/reviewers.mjs';
import { readJson, stateDir } from '../../lib/files.mjs';
import { gcloudToken as libToken } from '../../lib/gcloud.mjs';
import { REPO_ROOT } from '../../lib/product.mjs';
import { CAR_GATING_REVIEWER, CAR_REVIEWER_KEYS, carReviewerList } from '../../lib/settings.mjs';
import { GATING as LADDER_GATING, ROUND_ONE_ONLY } from '../lib/ladder.mjs';
import { BILLING as DEEPSEEK_BILLING } from '../lib/deepseek.mjs';
import { DUE_IN_ROUND_ONE, LATE_KEYS, minutes, NEVER_AGAIN, REVIEWERS as REPORT_COLUMNS } from '../car-report.mjs';
import { BILLING, HARNESS, REVIEWER_KEYS, UNCACHED_INPUT } from '../../quality/reviews.mjs';
import { DEFAULT_REVIEWERS, GATING_REVIEWER, REVIEWERS as CAR_SETTINGS_REVIEWERS } from '../../train/settings.mjs';
import { LETTER } from '../../quality/train-reviews.mjs';
import { SCORECARD_FIGURES, SCORECARD_STATE_COLUMNS } from '../../quality/check-views.mjs';
import { runEvents } from '../../quality/train-status.mjs';
import { instant } from '../../quality/reliability.mjs';
import { iso as railgunIso } from '../../train/watch/train-railgun.mjs';
import { isoOf as renderIso } from '../../train/render.mjs';
import { utc as leaseUtc, gcloudToken as leaseToken } from '../../train/lease.mjs';
import { gcloudToken as bigqueryToken } from '../../quality/bigquery.mjs';
import { stateDir as beatStateDir } from '../../train/beat-file.mjs';
import { systemPrefix } from '../../lib/system-root.mjs';

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RT = path.resolve(HERE, '..');

function sources() {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name !== 'node_modules' && e.name !== 'test') walk(p);
      } else if (/\.(mjs|js|m?ts)$/.test(e.name)) out.push([path.relative(RT, p).split(path.sep).join('/'), fs.readFileSync(p, 'utf8')]);
    }
  };
  walk(RT);
  return out;
}
const codeLines = (text) => text.split('\n').map((line, i) => [i + 1, line]).filter(([, line]) => !/^\s*(\/\/|\*|\/\*)/.test(line));

test('bqMs and bqIso read seconds, E-notation, ISO and a Date, and never throw', () => {
  assert.equal(bqIso('1.792163183E9'), '2026-10-16T15:06:23.000Z');
  assert.equal(bqIso('1.79216318306E9'), '2026-10-16T15:06:23.060Z');
  assert.equal(bqIso('1792163183'), '2026-10-16T15:06:23.000Z');
  assert.equal(bqIso(1792163183), '2026-10-16T15:06:23.000Z');
  assert.equal(bqIso(' 1.792163183e9 '), '2026-10-16T15:06:23.000Z');
  assert.equal(bqIso('2026-10-16T15:06:23Z'), '2026-10-16T15:06:23.000Z');
  assert.equal(bqIso(new Date('2026-10-16T15:06:23Z')), '2026-10-16T15:06:23.000Z');
  assert.equal(bqMs('1.792163183E9'), 1792163183000);
  for (const nothing of [null, undefined, '', '   ', 'garbage', '?', NaN, Infinity, new Date('x'), {}]) {
    assert.equal(bqMs(nothing), null, `bqMs(${String(nothing)})`);
    assert.equal(bqIso(nothing), null, `bqIso(${String(nothing)})`);
  }
  assert.ok(EPOCH_SECONDS.test('1.76000000123E9') && !EPOCH_SECONDS.test('2026-10-16'));
});

test("the files' own names for it are the one parser, and the two that threw no longer do", () => {
  for (const f of [railgunIso, renderIso]) {
    assert.equal(f('1.792163183E9'), '2026-10-16T15:06:23.000Z');
    assert.equal(f('garbage'), null);
  }
  // reliability.mjs reads a zoneless date string as UTC's, as BigQuery and HogQL write them.
  assert.equal(instant('2026-10-16 15:06:23'), '2026-10-16T15:06:23.000Z');
  assert.equal(instant('1.792163183E9'), '2026-10-16T15:06:23.000Z');
  assert.equal(instant(''), null);
  assert.deepEqual(runEvents({ run_id: 'r', started_at: '', wall_seconds: 60 }, new Set()), []);
  assert.deepEqual(runEvents({ run_id: 'r', started_at: 'garbage', wall_seconds: 60 }, new Set()), []);
  assert.equal(runEvents({ run_id: 'r', started_at: '1.792163183E9', wall_seconds: 60, commit: 'c' }, new Set())[1].ts, '2026-10-16T15:07:23.000Z');
});

test('utcMinute, ago and minSec: one format each', () => {
  assert.equal(utcMinute(Date.parse('2026-10-20T07:00:59Z')), '2026-10-20 07:00 UTC');
  assert.equal(utcMinute('2026-10-20T09:00:00+02:00'), '2026-10-20 07:00 UTC');
  assert.equal(utcMinute(new Date('2026-10-20T07:00:00Z')), '2026-10-20 07:00 UTC');
  assert.equal(utcMinute(null), null);
  assert.equal(utcMinute('garbage'), null);
  assert.equal(leaseUtc('garbage'), 'garbage', 'the lease prints what the store held when it is no moment');
  assert.equal(leaseUtc('2026-10-20T07:00:00Z'), '2026-10-20 07:00 UTC');
  assert.deepEqual([ago(45), ago(119), ago(125)], ['45 min', '119 min', '2 h 05 min']);
  assert.deepEqual([minSec(null), minSec(45), minSec(119.5), minSec(125)], ['–', '45 s', '2 min 0 s', '2 min 5 s']);
  assert.equal(minutes, minSec, "car-report.mjs's exported name is the one function");
});

test('no second copy of the time parser or the minute stamp', () => {
  const hits = [];
  for (const [file, text] of sources()) {
    if (file === 'lib/time.mjs') continue;
    for (const [n, line] of codeLines(text)) {
      if (/\(E\\d\+\)|E\[\+-\]\?\\d/.test(line)) hits.push(`${file}:${n} parses epoch seconds itself`);
      if (/toISOString\(\)\.slice\(0, ?16\)\.replace\('T', ' '\)/.test(line)) hits.push(`${file}:${n} writes the minute stamp itself`);
      if (/^\s*(export )?const minutes = \(s(ec)?\) =>/.test(line)) hits.push(`${file}:${n} formats a duration itself`);
    }
  }
  assert.deepEqual(hits, []);
});

test('the registry: one entry a reviewer, every field set, letters and names unique', () => {
  assert.deepEqual([...R.CAR_KEYS], ['sonnet', 'codex', 'gemini', 'deepseek', 'deepseek_agentic', 'gemini_toolless', 'kimi_agentic']);
  assert.deepEqual([...R.REVIEWER_KEYS], [...R.CAR_KEYS, 'claude']);
  const perCar = R.REVIEWERS.filter((r) => !r.trainOnly);
  for (const field of ['key', 'letter', 'model', 'label']) assert.equal(new Set(R.REVIEWERS.map((r) => r[field])).size, R.REVIEWERS.length, `${field} repeats`);
  assert.equal(new Set(perCar.map((r) => r.column)).size, perCar.length, 'column repeats');
  for (const r of R.REVIEWERS.filter((x) => x.trainOnly)) assert.ok(r.trainLevel && r.column == null && r.series == null && !r.gating, `${r.key}: train-level, no column, no pair, gates nothing`);
  for (const r of perCar) {
    assert.ok(['subscription', 'credits', 'platform key'].includes(r.billing), `${r.key}: billing`);
    assert.ok(['agentic', 'toolless'].includes(r.harness), `${r.key}: harness`);
    assert.ok(r.reads && (r.series || r.key === 'kimi_agentic') && r.letter.length === 1, `${r.key}: reads, series, letter`);
    assert.equal(Boolean(r.rule), !r.gating, `${r.key}: a round-1-only reviewer names the issue that made it so`);
  }
  assert.equal(R.GATING_REVIEWER, 'sonnet');
  assert.equal(R.REVIEWERS.filter((r) => r.gatesCar).length, 1);
  assert.ok(Object.isFrozen(R.REVIEWERS) && R.REVIEWERS.every(Object.isFrozen));
});

test("every caller's list is derived from the registry", () => {
  assert.deepEqual([...REVIEWER_KEYS], [...R.REVIEWER_KEYS]);
  assert.deepEqual([...CAR_SETTINGS_REVIEWERS], [...R.CAR_KEYS]);
  assert.equal(DEFAULT_REVIEWERS, R.CAR_DEFAULT, 'the default is RT_CAR_REVIEWERS (#1707)');
  assert.deepEqual([...CAR_REVIEWER_KEYS], [...R.CAR_KEYS], "the loader's copy of the per-car keys is the registry's");
  assert.equal(carReviewerList('sonnet,claude'), null, 'a train-level reviewer is no car reviewer');
  assert.ok(!R.REPORT_ORDER.some((r) => r.key === 'claude') && !R.NON_GATING.includes('claude') && !R.DUE_IN_ROUND_ONE.includes('claude'));
  assert.equal(CAR_GATING_REVIEWER, R.GATING_REVIEWER);
  assert.equal(GATING_REVIEWER, R.GATING_REVIEWER);
  assert.deepEqual(BILLING, R.BILLING);
  assert.deepEqual(HARNESS, R.HARNESS);
  assert.deepEqual([...UNCACHED_INPUT], ['gemini', 'gemini_toolless']);
  assert.deepEqual(LETTER, R.LETTER);
  assert.deepEqual(REPORT_COLUMNS.map((r) => r.key), ['sonnet', 'codex', 'gemini', 'gemini_toolless', 'deepseek', 'deepseek_agentic', 'kimi_agentic']);
  assert.deepEqual([...LATE_KEYS], ['codex', 'gemini', 'gemini_toolless', 'deepseek', 'deepseek_agentic', 'kimi_agentic']);
  assert.deepEqual([...NEVER_AGAIN], ['deepseek', 'deepseek_agentic', 'gemini_toolless', 'kimi_agentic']);
  assert.deepEqual([...DUE_IN_ROUND_ONE], R.REPORT_ORDER.map((r) => r.key).filter((k) => R.CAR_DEFAULT.includes(k) && k !== 'sonnet'));
  assert.deepEqual([...R.GATING], ['sonnet'], 'Sonnet alone gives a round its place (#1567)');
  assert.deepEqual([...R.RIDE_ORDER], ['sonnet', 'gemini', 'gemini_toolless', 'deepseek', 'deepseek_agentic', 'kimi_agentic', 'codex', 'claude']);
  assert.deepEqual(R.COST_NOTE.sonnet, 'subscription, at API prices');
  for (const r of R.REVIEWERS) assert.equal(R.KEY_OF_LETTER[r.letter], r.key);
});

test("the image's own copies (ladder.mjs, lib/deepseek.mjs) agree with the registry", () => {
  assert.deepEqual([...ROUND_ONE_ONLY].sort(), [...R.NON_GATING].sort());
  assert.deepEqual([...LADDER_GATING], [...R.GATING]);
  assert.equal(DEEPSEEK_BILLING, R.BILLING.deepseek_agentic);
  // And they stay out of the registry's import, or the job dies at its first line (gemini-direct-1023.test.mjs walks the image).
  for (const file of ['lib/ladder.mjs', 'lib/deepseek.mjs']) assert.doesNotMatch(fs.readFileSync(path.join(HERE, file), 'utf8'), /from '\.\.\/\.\.\/lib\//, `${file} imports from outside the image`);
});

test('no second copy of the reviewer list', () => {
  const allowed = new Set(['lib/reviewers.mjs', 'cloud-reviewer/lib/ladder.mjs', 'lib/settings.mjs', 'quality/check-views.mjs']);
  const KEY = /['"`](sonnet|codex|gemini|deepseek|deepseek_agentic|gemini_toolless|kimi_agentic)['"`]|\b(sonnet|codex|gemini|deepseek|deepseek_agentic|gemini_toolless|kimi_agentic)\s*:\s*['"{]/g;
  const NAME = /['"](Sonnet|Codex|Gemini|DeepSeek|DeepSeek agentic|Gemini toolless|Kimi)['"]/g;
  const hits = [];
  for (const [file, text] of sources()) {
    if (allowed.has(file)) continue;
    for (const [n, line] of codeLines(text)) {
      const keys = new Set([...line.matchAll(KEY)].map((m) => m[1] ?? m[2]));
      const names = new Set([...line.matchAll(NAME)].map((m) => m[1]));
      if ((keys.size >= 3 && !/r\.key === /.test(line)) || names.size >= 4) hits.push(`${file}:${n}`);
    }
  }
  assert.deepEqual(hits, []);
});

test('every scorecard series has its pair, precision, mark and state in v_train_scorecard', () => {
  const view = fs.readFileSync(path.join(RT, 'quality', 'views', 'v_train_scorecard.sql'), 'utf8');
  assert.deepEqual(R.SCORECARD_SERIES.map(([s]) => s), ['sonnet', 'gemini', 'gemini_toolless', 'deepseek', 'codex']);
  for (const [series] of R.SCORECARD_SERIES) {
    const keys = R.seriesKeys(series);
    const pick = keys.length === 1 ? `reviewer = '${keys[0]}'` : `reviewer IN \\(${keys.map((k) => `'${k}'`).join(', ')}\\)`;
    for (const part of ['real', 'false']) assert.match(view, new RegExp(`SUM\\(IF\\(${pick}, verified_${part}, NULL\\)\\) AS ${series}_${part}\\b`), `${series}_${part}`);
    for (const column of ['precision', 'state', 'note', 'precision_worse']) assert.match(view, new RegExp(` AS ${series}_${column}\\b`), `${series}_${column}`);
    assert.ok(SCORECARD_FIGURES.some(([name]) => name === `${series}_precision`), `${series}_precision has no mark in check-views`);
    assert.ok(SCORECARD_STATE_COLUMNS.includes(`${series}_state`), `${series}_state is not in check-views' states fixture`);
    for (const key of keys) assert.match(view, new RegExp(`reviewer IN \\([^)]*'${key}'`), `${key} is filtered out of the reviewers' rows`);
  }
  assert.doesNotMatch(view, /reviewer IN \('gemini', 'gemini_toolless'\)/, "the toolless Gemini is never added into Gemini's pair");
});

test('readJson, stateDir, gcloudToken and REPO_ROOT: one each', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'one-def-1246-'));
  fs.writeFileSync(path.join(dir, 'ok.json'), '{"a":1}');
  fs.writeFileSync(path.join(dir, 'bad.json'), '{');
  assert.deepEqual(readJson(path.join(dir, 'ok.json')), { a: 1 });
  assert.equal(readJson(path.join(dir, 'bad.json')), null);
  assert.deepEqual(readJson(path.join(dir, 'none.json'), {}), {});
  assert.equal(stateDir('/home/x'), path.join('/home/x', '.rational-trains'));
  assert.equal(beatStateDir, stateDir);
  assert.equal(leaseToken, libToken);
  assert.equal(bigqueryToken, libToken);
  assert.ok(fs.existsSync(path.join(REPO_ROOT, systemPrefix(), 'lib', 'product.mjs')));
  const hits = [];
  for (const [file, text] of sources()) {
    // ci/flag-context.mjs keeps its own: the app's type check takes it in, and config.mjs with it would not type (its header says why).
    if (file === 'lib/product.mjs' || file === 'ci/flag-context.mjs') continue;
    for (const [n, line] of codeLines(text)) {
      if (/path\.resolve\(path\.dirname\(fileURLToPath\(import\.meta\.url\)\), '\.\.(\/\.\.|', '\.\.)'\)/.test(line)) hits.push(`${file}:${n} resolves the repository's root itself`);
      if (/^(export )?(const|function) (readJson|gcloudToken|stateDir)\b/.test(line) && !['lib/files.mjs', 'lib/gcloud.mjs', 'train/dispatch-kick.mjs', 'train/watchdog.mjs', 'quality/write-test-run.mjs'].includes(file)) hits.push(`${file}:${n} defines ${line.match(/(readJson|gcloudToken|stateDir)/)[1]} itself`);
    }
  }
  assert.deepEqual(hits, []);
});
