// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyVerdicts, buildCar, findingsOf, isRunning, knownOf, parseVerdict, postedData, readyToDeploy, renderCar, saveEarlierRounds } from '../car-report.mjs';
import { findingRows, idParts, reviewRunRows, eventRow, BILLING } from '../../quality/reviews.mjs';
import { OLD_CACHES } from '../../lib/files.mjs';

const HEAD = 'abc1234def5678abc1234def5678abc1234def56';
const tests = { commit: 'abc1234', run: 'x_abc1234_ff', verdict: 'PASSED', tests: { passed: 10, total: 10 }, files: { failed: 0, total: 2 }, lint: { errors: 0, warnings: 0 }, seconds: 90, wallSeconds: 200, costUsd: 0.2, report: null };
const sonnet = { kind: 'claude-review', model: 'claude-sonnet-5-5', head: HEAD, gate: 'PASS', kept: [{ severity: 'P2', title: 'a sonnet one', where: 'tools/x.mjs:40' }], dropped: [], stray: [], knownIssues: [], changedRead: 2, readable: 2, seconds: 120, costUsd: 0.4 };
const gemini = { head: HEAD, gate: 'PASS (no findings)', kept: [], dropped: [], stray: [], changedRead: 2, diffFiles: 2, seconds: 400, costUsd: 0.9 };
const deepseek = {
  kind: 'deepseek-review',
  model: 'deepseek-v4-pro',
  effort: 'high',
  head: HEAD,
  gate: 'FAIL (1 critical finding)',
  kept: [{ severity: 'P1', title: 'a deepseek one', where: 'tools/x.mjs:44' }, { severity: 'P2', title: 'another', where: 'tools/y.mjs:3' }],
  dropped: [{ severity: 'P1', title: 'cannot check', cited: 'z.js', verdict: 'dropped: no quote' }],
  stray: [],
  knownIssues: ['tools/y.mjs:9 a small thing'],
  changedRead: 2,
  readable: 2,
  usage: { input: 120_000, cached: 0, cacheMiss: 120_000, output: 50_000, reasoning: 45_000 },
  seconds: 600,
  costUsd: 0.178,
  billing: 'platform key',
};
const dataOf = (body) => postedData(body);

test('DeepSeek is a column of its own, with D rows and D verdicts', () => {
  assert.deepEqual(parseVerdict('D1=real:fixed'), ['D1', { verdict: 'real', note: 'fixed' }]);
  assert.deepEqual(parseVerdict('DD1=unchecked'), ['DD1', { verdict: 'unchecked', note: '' }]);
  assert.deepEqual(parseVerdict('DK1=false:no')[0], 'DK1');
  assert.deepEqual(parseVerdict('R1D2=false')[0], 'R1D2');
  assert.deepEqual(parseVerdict('SD1=real')[0], 'SD1', "Sonnet's dropped claim keeps its id");
  const rows = findingsOf({ sonnet, gemini, deepseek });
  assert.deepEqual(rows.map((r) => r.id), ['S1', 'D1', 'D2', 'DD1']);
  assert.deepEqual(rows.find((r) => r.id === 'D1').also, ['S1']);
  const known = knownOf({ sonnet, gemini, deepseek });
  assert.deepEqual(known.map((k) => [k.id, k.where]), [['DK1', 'tools/y.mjs:9']]);
  applyVerdicts(rows, {}, [parseVerdict('S1=real:fixed'), parseVerdict('D1=false:the guard is at line 12'), parseVerdict('D2=real:fixed'), parseVerdict('DD1=unchecked:judged from the diff')]);
  const body = renderCar({ pr: 900, head: HEAD, tests, sonnet, gemini, deepseek, rows, known, version: null });
  assert.match(body, /^\| \| Sonnet 5\.6 \| Gemini \| DeepSeek V4 Pro \(high\) \|$/m);
  assert.match(body, /\| cost \| \$0\.40 \(subscription\) \| \$0\.90 \(credits\) \| \$0\.18 \(platform key\) \|/);
  assert.match(body, /\| verified real \| \*\*1\*\* \| \*\*0\*\* \| \*\*1\*\* \|/);
  assert.match(body, /\| D1 = S1 \| DeepSeek \| P1 \|/);
  assert.match(body, /\| DK1 \| 1 \/ 3 \| DeepSeek \|/);
  assert.match(body, /DeepSeek has no tools at all: it is handed the changed files whole, tracked files only and scrubbed, and never blocks the merge/);
  const data = dataOf(body);
  assert.deepEqual(data.reviewers, ['sonnet', 'gemini', 'deepseek']);
  assert.deepEqual([data.deepseek.kept, data.deepseek.real, data.deepseek.false, data.deepseek.costUsd], [2, 1, 1, 0.178]);
  assert.doesNotMatch(renderCar({ pr: 901, head: HEAD, tests, sonnet, gemini, rows: findingsOf({ sonnet, gemini }), version: null }), /DeepSeek/);
});

test("DeepSeek's failure is said in the report and blocks nothing", () => {
  for (const why of ['rate limited (429): Rate Limit Reached, after 3 attempts', 'timed out after 25 min', 'not logged in: run deepseek-login']) {
    const failed = { ...deepseek, gate: `FAIL (${why})`, kept: [], dropped: [], knownIssues: [], costUsd: null, usage: null };
    const rows = findingsOf({ sonnet, deepseek: failed });
    applyVerdicts(rows, {}, [parseVerdict('S1=false:not so')]);
    const body = renderCar({ pr: 902, head: HEAD, tests, sonnet, gemini, deepseek: failed, rows, version: null });
    assert.ok(body.includes(`\` FAIL (${why}) \``), why);
    const round = { head: HEAD, ...Object.fromEntries(['sonnet', 'codex', 'gemini', 'deepseek'].map((k) => [k, dataOf(body)[k]])), findings: rows.map(({ id, model, kind, severity, verdict }) => ({ id, model, kind, severity, verdict })) };
    assert.equal(readyToDeploy({ rounds: [round], testsPassed: true, head: HEAD }), true, why);
  }
  const alone = { head: HEAD, deepseek: { ran: true, gate: 'PASS' }, findings: [] };
  assert.equal(readyToDeploy({ rounds: [alone], testsPassed: true, head: HEAD }), false);
});

test('a DeepSeek review still out reads as running, not missing', () => {
  const body = renderCar({ pr: 903, head: HEAD, tests, sonnet, gemini, rows: findingsOf({ sonnet, gemini }), version: null, deepseekRunning: true });
  assert.match(body, /^\| gate \| ` PASS ` \| ` PASS \(no findings\) ` \| running \(not blocking\) \|$/m);
  const startedAt = '2026-10-13T10:00:00.000Z';
  const at = (min) => Date.parse(startedAt) + min * 60_000;
  const marker = { head: HEAD, startedAt, timeoutSeconds: 1500 };
  assert.equal(isRunning(marker, HEAD, null, at(5)), true);
  assert.equal(isRunning(marker, HEAD, null, at(31)), false, 'past its timeout and five minutes: a killed run');
  assert.equal(isRunning({ ...marker, ended: startedAt }, HEAD, null, at(5)), false);
  assert.equal(isRunning(marker, 'f'.repeat(40), null, at(5)), false, 'another head');
  assert.equal(isRunning(marker, HEAD, deepseek, at(5)), false, 'landed');
  assert.equal(isRunning(marker, HEAD, { ...deepseek, head: 'f'.repeat(40) }, at(5)), true, 'only an older head has landed');
});

test('in round 2 DeepSeek reads "not run (round 1 only)", by the rule', () => {
  const r1 = { head: '1'.repeat(40), sonnet: { ran: true, gate: 'PASS', kept: 1, real: 1, false: 0, design: 0, pending: 0, realCritical: 0, both: 0, seconds: 60, costUsd: 0.2 }, gemini: { ran: true, gate: 'PASS', kept: 0, real: 0, false: 0, design: 0, pending: 0, realCritical: 0, both: 0, seconds: 300, costUsd: 0.9 }, deepseek: { ran: true, gate: 'PASS', kept: 0, real: 0, false: 0, design: 0, pending: 0, realCritical: 0, both: 0, seconds: 500, costUsd: 0.15 } };
  const body = renderCar({ pr: 904, head: HEAD, tests, sonnet, gemini: null, rows: findingsOf({ sonnet }), version: null, earlier: [r1] });
  assert.match(body, /round 2 \/ 3/);
  assert.match(body, /^\| gate \| ` PASS ` \| not run \(round 1 only\) \| not run \(round 1 only\) \|$/m);
  assert.match(body, /^_Gemini and DeepSeek review round 1 only \(#774, #847\): rounds 2 and 3 are Sonnet's alone, so nothing is missing here\._$/m);
  assert.match(body, /\| 1 \/ 3 at `1111111` \| 1 \/ 1 \/ 0 \| 0 \/ 0 \/ 0 \| 0 \/ 0 \/ 0 \|/);
});

test('a late DeepSeek review is triaged in its own round', () => {
  const H1 = '1'.repeat(40);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'car-report-847-'));
  const before = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = dir;
  try {
    const reviews = path.join(dir, OLD_CACHES.reviews);
    fs.mkdirSync(reviews, { recursive: true });
    const stats = { ran: true, gate: 'PASS', kept: 1, real: 1, false: 0, design: 0, pending: 0, realCritical: 0, both: 0, seconds: 10, costUsd: 0.1 };
    fs.writeFileSync(
      path.join(reviews, 'rounds-9.json'),
      JSON.stringify([{ head: H1, recordedAt: '2026-10-13T00:00:00.000Z', sonnet: stats, gemini: stats, places: [{ id: 'S1', where: 's.js:1', model: 'Sonnet', matched: false }, { id: 'G1', where: 'g.js:10', model: 'Gemini', matched: false }], findings: [], known: [] }]),
    );
    fs.writeFileSync(path.join(reviews, `deepseek-9-${H1}.json`), JSON.stringify({ ...deepseek, head: H1, kept: [{ severity: 'P2', title: 'late one', where: 'g.js:12' }], dropped: [], knownIssues: ['x.js:4 a nit'] }));
    const files = { sonnet: path.join(dir, 's.json'), gemini: path.join(dir, 'none.json'), codex: path.join(dir, 'none.json'), deepseek: path.join(dir, 'none.json'), tests: path.join(dir, 'none.json') };
    fs.writeFileSync(files.sonnet, JSON.stringify({ ...sonnet, kept: [] }));
    const car = buildCar({ pr: 9, view: { headRefName: 'feat/9-x', headRefOid: HEAD }, a: { ...files, verdict: ['R1D1=real:fixed in 2222222', 'R1DK1=false:not so'] } });
    assert.match(car.body, /\*\*DeepSeek, landed late, for round 1 \/ 3 at `1111111`:\*\* ` FAIL \(1 critical finding\) ` · 2 to judge/);
    assert.match(car.body, /\| R1D1 \| P2 \| ` late one ` \| ` g\.js:12 ` \| real: fixed in 2222222 \|/);
    const round = car.rounds[0];
    assert.deepEqual([round.deepseek.late, round.deepseek.kept, round.deepseek.real, round.deepseek.both], [true, 1, 1, 1]);
    assert.equal(round.gemini.both, 1, "the on-time Gemini's place it matched counts for Gemini too");
    assert.deepEqual(car.lateRows.map((r) => [r.id, r.also]), [['R1D1', ['R1G1']]]);
    const rows = findingRows({ pr: 9, rounds: car.rounds, late: car.lateRows });
    assert.deepEqual(rows.map((r) => [r.finding_id, r.reviewer, r.verdict, r.overlap_ids]), [['R1D1', 'deepseek', 'real', ['G1']]]);
    const runs = reviewRunRows({ pr: 9, rounds: car.rounds });
    const ds = runs.find((r) => r.reviewer === 'deepseek');
    assert.deepEqual([ds.round, ds.late, ds.billing, ds.model, ds.verified_real], [1, true, 'platform key', 'deepseek-v4-pro', 1]);
  } finally {
    if (before === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("an earlier head's round keeps DeepSeek's review from its per-head copy", () => {
  const OLD = 'a'.repeat(40);
  const NEW = 'b'.repeat(40);
  const view = { headRefName: 'feat/7-x', headRefOid: NEW, title: 'feat: x (#7)', commits: [{ oid: OLD }, { oid: NEW }] };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'car-report-847-'));
  const before = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = dir;
  try {
    const reviews = path.join(dir, OLD_CACHES.reviews);
    fs.mkdirSync(reviews, { recursive: true });
    fs.writeFileSync(path.join(reviews, `sonnet-7-${OLD}.json`), JSON.stringify({ ...sonnet, head: OLD }));
    fs.writeFileSync(path.join(reviews, `deepseek-7-${OLD}.json`), JSON.stringify({ ...deepseek, head: OLD }));
    assert.deepEqual(saveEarlierRounds({ pr: 7, view }), [OLD]);
    const [round] = JSON.parse(fs.readFileSync(path.join(reviews, 'rounds-7.json'), 'utf8'));
    assert.deepEqual([round.sonnet.ran, round.deepseek.ran, round.deepseek.late], [true, true, undefined]);
    assert.deepEqual(round.findings.map((f) => f.id), ['S1', 'D1', 'D2', 'DD1']);
    assert.deepEqual(round.known.map((k) => k.id), ['DK1']);
  } finally {
    if (before === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("DeepSeek's rows in example_dataset say reviewer = 'deepseek'", () => {
  assert.equal(BILLING.deepseek, 'platform key');
  assert.deepEqual(idParts('D1'), { reviewer: 'deepseek', kind: 'kept' });
  assert.deepEqual(idParts('DD2'), { reviewer: 'deepseek', kind: 'dropped' });
  assert.deepEqual(idParts('DS1'), { reviewer: 'deepseek', kind: 'stray' });
  assert.deepEqual(idParts('R2D3'), { reviewer: 'deepseek', kind: 'kept' });
  assert.deepEqual(idParts('SD1'), { reviewer: 'sonnet', kind: 'dropped' });
  const round = { head: HEAD, deepseek: { ran: true, model: 'deepseek-v4-pro', effort: 'high', gate: 'PASS', kept: 1, real: 0, false: 0, pending: 1, seconds: 600, costUsd: 0.178, tokens: { input: 120_000, cached: 0, output: 50_000 } }, findings: [{ id: 'D1', model: 'DeepSeek', kind: 'kept', severity: 'P2', title: 't', where: 'a.js:1', verdict: 'pending', also: ['S1'] }] };
  const [run] = reviewRunRows({ pr: 9, rounds: [round] });
  assert.deepEqual([run.reviewer, run.billing, run.cost_usd, run.tokens_input, run.tokens_output, run.effort], ['deepseek', 'platform key', '0.178', 120_000, 50_000, 'high']);
  const [finding] = findingRows({ pr: 9, rounds: [round] });
  assert.deepEqual([finding.reviewer, finding.kind, finding.overlap_ids], ['deepseek', 'kept', ['S1']]);
  const ev = eventRow({ id: 'x', stage: 'review_start', ts: '2026-10-13T00:00:00Z', pr: 9, reviewer: 'deepseek', head: HEAD, source: 'deepseek-pr' });
  assert.equal(ev.reviewer, 'deepseek');
});
