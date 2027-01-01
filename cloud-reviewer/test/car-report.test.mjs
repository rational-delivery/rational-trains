import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseVerdict, findingsOf, knownOf, applyVerdicts, modelStats, staleness, renderCar, renderTrain, earlierHeads, inCommitOrder, saveEarlierRounds, refreshRounds, buildCar, filesOfHead, postedData, countsAsRound, ladderNumbers, roundOneLine, carEstimate, readyToDeploy, trainVersionOf, recordedBody } from '../car-report.mjs';
import { carEvidence } from '../lib/report-evidence.mjs';
import { reviewsLetMerge } from '../lib/ladder.mjs';
import { carReviewers } from '../../lib/reviewers.mjs';
import { carSizeOf } from '../../train/settings.mjs';
import { loadSettings } from '../../lib/settings.mjs';
import { idParts, reviewRunRows } from '../../quality/reviews.mjs';
import { PRODUCT } from '../../ci/test/fixtures/product.mjs';
import { issueSaid } from '../../ci/test/fixtures/issue-gh.mjs';

const HEAD = 'abc1234def5678abc1234def5678abc1234def56';
const codex = { merge: HEAD, gate: 'FAIL (1 critical finding)', kept: [{ severity: 'P1', title: 'service_role key passes the scan', where: 'rational-trains/ci/cloud-test.sh:62' }, { severity: 'P2', title: 'reports can collide', where: 'rational-trains/ci/cloud-test.sh:35' }], dropped: [], stray: [], changedRead: 3, readable: 3, seconds: 180, costUsd: 0.24 };
const gemini = { head: HEAD, gate: 'FAIL (1 critical finding without a checkable File: and Quote:)', kept: [{ severity: 'P2', title: 'run folder may collide', where: 'rational-trains/ci/cloud-test.sh:40' }], dropped: [{ severity: 'P1', title: 'auth guard removed', cited: 'old/guard.js:3', verdict: 'dropped: cites a file the change deleted' }, { severity: 'P3', title: 'nit', cited: 'x.js', verdict: 'dropped: no quote' }], stray: ['**[P1]** the session check is gone\nmore'], changedRead: 5, diffFiles: 7, seconds: 554, costUsd: 0.97, refusedTools: ['run_shell_command'] };
// Sonnet's review gives a round its place (#1567): a Codex and Gemini car takes its round by it.
const passed = { kind: 'claude-review', head: HEAD, gate: 'PASS (no findings)', kept: [], dropped: [], stray: [], changedRead: 3, readable: 3, seconds: 60, costUsd: 0.1, billing: 'subscription' };
const ranS = { ran: true, kept: 0, real: 0, false: 0, design: 0, pending: 0, realCritical: 0, both: 0, seconds: 60, costUsd: 0.1 };
const tests = { commit: 'abc1234', run: '2026_x_abc1234_ff', verdict: 'PASSED', tests: { passed: 4114, total: 4114 }, files: { failed: 0, total: 298 }, lint: { errors: 0, warnings: 6 }, reviewer: { pass: 89 }, ci: { pass: 4 }, seconds: 97, wallSeconds: 232, costUsd: 0.3, report: 'https://storage.cloud.google.com/x/report.html' };

test('a verdict is <id>=<real|false|design|test|unchecked>[:note]', () => {
  assert.deepEqual(parseVerdict('C1=real:fixed in abc1234'), ['C1', { verdict: 'real', note: 'fixed in abc1234' }]);
  assert.deepEqual(parseVerdict('GD1=unchecked:the guard moved to auth.js'), ['GD1', { verdict: 'unchecked', note: 'the guard moved to auth.js' }]);
  assert.throws(() => parseVerdict('C1=maybe'));
  assert.throws(() => parseVerdict('X1=real'));
});

test('uncheckable critical claims are rows of their own; overlaps are per model', () => {
  const rows = findingsOf({ codex, gemini });
  assert.deepEqual(rows.map((r) => [r.id, r.kind]), [['C1', 'kept'], ['C2', 'kept'], ['G1', 'kept'], ['GD1', 'dropped'], ['GS1', 'stray']]);
  assert.deepEqual(rows.find((r) => r.id === 'C2').also, ['G1']);
  applyVerdicts(rows, {}, [['C1', { verdict: 'real', note: '' }]]);
  const g = modelStats(gemini, rows, 'Gemini');
  assert.deepEqual([g.kept, g.uncheckable, g.pending, g.both], [1, 2, 3, 1]);
  assert.equal(modelStats(codex, rows, 'Codex').realCritical, 1);
});

test("a stored verdict applies only to the same finding of the same head", () => {
  const rows = findingsOf({ codex });
  const store = applyVerdicts(rows, {}, [['C1', { verdict: 'false', note: 'checked' }]]);
  const rerun = findingsOf({ codex: { ...codex, kept: [{ severity: 'P1', title: 'a different claim', where: 'a.js:1' }] } });
  applyVerdicts(rerun, store);
  assert.equal(rerun[0].verdict, 'pending');
  const newHead = findingsOf({ codex: { ...codex, merge: 'f'.repeat(40) } });
  applyVerdicts(newHead, store);
  assert.equal(newHead[0].verdict, 'pending');
  assert.throws(() => applyVerdicts(rows, {}, [['C9', { verdict: 'real', note: '' }]]), /no C9/);
});

test('a source from another commit, or from uncommitted changes, is stale', () => {
  assert.equal(staleness({ ...tests, kind: 'tests' }, HEAD), null);
  assert.match(staleness({ ...tests, kind: 'tests', commit: 'abc1234-dirty' }, HEAD), /uncommitted/);
  assert.match(staleness({ ...tests, kind: 'tests', commit: '9999999' }, HEAD), /run on 9999999/);
  assert.equal(staleness(gemini, HEAD), null);
  assert.match(staleness({ ...codex, merge: 'f'.repeat(40) }, HEAD), /reviewed fffffff/);
  const body = renderCar({ pr: 473, head: HEAD, tests, codex: { ...codex, merge: 'f'.repeat(40) }, gemini, rows: findingsOf({ codex: { ...codex, merge: 'f'.repeat(40) }, gemini }), version: '0.1.180' });
  assert.match(body, /stale: reviewed fffffff/);
  assert.doesNotMatch(body, /service_role key passes/);
  const data = JSON.parse(body.match(/<!-- car-report-data (\{[\s\S]*?\}) -->/)[1]);
  assert.equal(data.codex.costUsd, null);
  assert.equal(data.codex.seconds, null);
});

test("a dropped claim's reason is shown as code", () => {
  const evil = { ...gemini, dropped: [{ severity: 'P1', title: 'x', cited: 'a.js:1', verdict: 'dropped: quote not in file ("![x](https://evil.example/p.png)")' }] };
  const body = renderCar({ pr: 1, head: HEAD, tests: null, codex: null, gemini: evil, rows: findingsOf({ gemini: evil }), version: null });
  const outside = body.replace(/(`+) [\s\S]*? \1/g, '');
  assert.doesNotMatch(outside, /!\[x\]/);
});

test('the car comment has the tables, the hidden data, and titles only', () => {
  const kept = [...codex.kept, { severity: 'P3', title: '@team ping', where: 'a.js:1', text: 'BODY TEXT' }];
  const body = renderCar({ pr: 473, head: HEAD, tests, sonnet: passed, codex: { ...codex, kept }, gemini, rows: findingsOf({ sonnet: passed, codex: { ...codex, kept }, gemini }), version: '0.1.180' });
  assert.match(body, /^<!-- car-report -->\n### Car report: PR #473 · v0\.1\.180 · round 1 \/ 3 · `abc1234`/);
  assert.match(body, /4114\/4114 tests/);
  assert.match(body, /\| time \| 1 min 0 s \| 3 min 0 s \| 9 min 14 s \|/);
  assert.match(body, /\$0\.24 \(platform key\) \| \$0\.97 \(credits\)/);
  assert.match(body, /the gate could not check it/);
  assert.doesNotMatch(body, /BODY TEXT/);
  const data = JSON.parse(body.match(/<!-- car-report-data (\{[\s\S]*?\}) -->/)[1]);
  assert.equal(data.codex.kept, 3);
  assert.equal(data.tests.passed, 4114);
});

test('the train report adds the cars up and keeps unknowns unknown', () => {
  const car = (pr, cReal, cFalse, gReal, gFalse, cCost) => ({ pr, tests: { verdict: 'PASSED', seconds: 100, costUsd: 0.3 }, codex: { ran: true, kept: cReal + cFalse, real: cReal, false: cFalse, design: 0, pending: 0, both: 1, realCritical: 1, seconds: 200, costUsd: cCost }, gemini: { ran: true, kept: gReal + gFalse, real: gReal, false: gFalse, design: 0, pending: 0, both: 0, realCritical: 0, seconds: 400, costUsd: 0.9 }, findings: [] });
  const body = renderTrain([car(1, 2, 1, 1, 0, 0.3), car(2, 1, 0, 0, 2, null)]);
  assert.match(body, /\| verified real \| \*\*3\*\* \| \*\*1\*\* \|/);
  assert.match(body, /\| precision \(real ÷ real \+ false\) \| 75% \| 33% \|/);
  assert.match(body, /\$0\.30 \+ 1 unknown \(platform key\) \| \$1\.80 \(credits\)/);
  assert.match(body, /\| findings at a place another also found \| 2 \| 0 \|/);
});

test('every round counts: earlier rounds are listed and summed', () => {
  const r1 = { head: 'a'.repeat(40), sonnet: ranS, codex: { ran: true, kept: 3, real: 3, false: 0, design: 0, pending: 0, realCritical: 2, both: 0, seconds: 209, costUsd: 0.3 }, gemini: { ran: true, kept: 1, real: 1, false: 0, design: 0, pending: 0, realCritical: 0, both: 0, seconds: 394, costUsd: 1.12 } };
  const clean = { ...codex, kept: [], merge: HEAD };
  const body = renderCar({ pr: 473, head: HEAD, tests, sonnet: passed, codex: clean, gemini: { ...gemini, kept: [], dropped: [], stray: [] }, rows: findingsOf({ sonnet: passed, codex: clean, gemini: { ...gemini, kept: [], dropped: [], stray: [] } }), version: '0.1.180', earlier: [r1] });
  assert.match(body, /### Car report: PR #473 · v0\.1\.180 · round 2 \/ 3 · `abc1234`/);
  assert.match(body, /\| 1 \/ 3 at `aaaaaaa` \| 0 \/ 0 \/ 0 \| 3 \/ 3 \/ 0 \| 1 \/ 1 \/ 0 \| 1 min 0 s \/ 3 min 29 s \/ 6 min 34 s \| \$0\.10 \/ \$0\.30 \/ \$1\.12 \|/);
  const data = JSON.parse(body.match(/<!-- car-report-data (\{[\s\S]*?\}) -->/)[1]);
  assert.equal(data.totals.codex.real, 3);
  assert.equal(data.totals.codex.rounds, 2);
  assert.ok(Math.abs(data.totals.gemini.costUsd - (1.12 + 0.97)) < 1e-9);
  assert.match(renderTrain([data]), /\| verified real \| \*\*0\*\* \| \*\*3\*\* \| \*\*1\*\* \|/);
});

test('a commit with no review of its own shows the rounds, not an empty round', () => {
  const r1 = { head: 'a'.repeat(40), sonnet: ranS, codex: { ran: true, kept: 3, real: 3, false: 0, design: 0, pending: 0, realCritical: 2, both: 0, seconds: 209, costUsd: 0.53 }, gemini: { ran: true, kept: 1, real: 1, false: 0, design: 0, pending: 0, realCritical: 0, both: 0, seconds: 394, costUsd: 1.12 } };
  const old = { ...codex, merge: 'b'.repeat(40) };
  const oldG = { ...gemini, head: 'b'.repeat(40) };
  const body = renderCar({ pr: 473, head: HEAD, tests, codex: old, gemini: oldG, rows: findingsOf({ codex: old, gemini: oldG }), version: '0.1.180', earlier: [r1] });
  assert.doesNotMatch(body, /round 2|round 3/);
  assert.match(body, /\*\*Reviews:\*\* none of this commit itself; it carries the fixes from the last round \(at `aaaaaaa`\)/);
  assert.match(body, /\| \*\*all 1 round\*\* \| 0 \/ \*\*0\*\* \/ 0 \| 3 \/ \*\*3\*\* \/ 0 \|/);
  const data = JSON.parse(body.match(/<!-- car-report-data (\{[\s\S]*?\}) -->/)[1]);
  assert.equal(data.rounds, 1);
  assert.equal(data.totals.codex.real, 3);
});

test('a Gemini review still out for this head reads as running, not missing', () => {
  const body = renderCar({ pr: 476, head: HEAD, tests, sonnet: passed, codex, gemini: null, rows: findingsOf({ sonnet: passed, codex }), version: '0.1.181', geminiRunning: true });
  assert.match(body, /\| gate \| ` PASS \(no findings\) ` \| ` FAIL \(1 critical finding\) ` \| running \(not blocking\) \|/);
  const stale = { ...gemini, head: 'c'.repeat(40) };
  assert.match(renderCar({ pr: 476, head: HEAD, tests, codex, gemini: stale, rows: findingsOf({ codex, gemini: stale }), version: null, geminiRunning: true }), /running \(not blocking\)/);
  assert.match(renderCar({ pr: 476, head: HEAD, tests, codex, gemini: null, rows: findingsOf({ codex }), version: null }), /did not run/);
});

test("a late Gemini review gets its own rows and lands in its own round's numbers", () => {
  const h1 = 'd'.repeat(40);
  const round1 = { head: h1, sonnet: ranS, codex: { ran: true, kept: 1, real: 1, false: 0, design: 0, pending: 0, realCritical: 0, both: 0, seconds: 100, costUsd: 0.3 }, gemini: { ran: false } };
  const lateG = { ...gemini, head: h1 };
  const lateRows = findingsOf({ gemini: lateG }, 'R1');
  assert.deepEqual(lateRows.map((r) => r.id), ['R1G1', 'R1GD1', 'R1GS1']);
  applyVerdicts(lateRows, {}, [parseVerdict('R1G1=false:checked'), parseVerdict('R1GD1=unchecked:judged from the diff')]);
  round1.gemini = modelStats(lateG, lateRows, 'Gemini');
  const body = renderCar({ pr: 476, head: HEAD, tests, codex, gemini: null, rows: findingsOf({ codex }), version: null, earlier: [round1], late: [{ index: 0, round: round1, gemini: lateG, rows: lateRows }] });
  assert.match(body, /Gemini, landed late, for round 1 \/ 3 at `ddddddd`/);
  assert.match(body, /\| R1G1 \| P2 \|/);
  const data = JSON.parse(body.match(/<!-- car-report-data (\{[\s\S]*?\}) -->/)[1]);
  assert.equal(data.totals.gemini.false, 1);
  assert.equal(data.totals.gemini.rounds, 1);
});

test('a cloud run with no verdict and no exit code reads UNKNOWN', () => {
  const unknown = { commit: 'abc1234', run: 'x_abc1234_ff', seconds: null, costUsd: null, report: null };
  assert.match(renderCar({ pr: 1, head: HEAD, tests: unknown, gemini: null, rows: [], version: null }), /\*\*Tests in the cloud:\*\* UNKNOWN ·/);
});

test("a run with no summary is judged by its exit code in the train's data", () => {
  const noSummary = { commit: 'abc1234', run: 'x_abc1234_ff', exit: 0, seconds: null, costUsd: 0.2, report: null };
  const body = renderCar({ pr: 1, head: HEAD, tests: noSummary, codex: null, gemini: null, rows: [], version: null });
  const data = JSON.parse(body.match(/<!-- car-report-data (\{[\s\S]*?\}) -->/)[1]);
  assert.equal(data.tests.verdict, 'PASSED');
});

test('stored verdicts outlive a report that does not show their row', () => {
  const rows = findingsOf({ codex });
  const store = applyVerdicts(rows, { R1G1: { verdict: 'false', note: 'x', title: 't', where: 'a.js:1', head: 'h1' } }, [['C1', { verdict: 'real', note: '' }]]);
  assert.ok(store.R1G1);
  assert.equal(store.C1.verdict, 'real');
  const moved = findingsOf({ codex: { ...codex, kept: [{ severity: 'P1', title: 'another', where: 'b.js:2' }] } });
  const after = applyVerdicts(moved, store);
  assert.equal(moved[0].verdict, 'pending');
  assert.ok(!after.C1);
  assert.ok(after.R1G1);
});

const sonnet = { kind: 'claude-review', head: HEAD, gate: 'FAIL (1 critical finding)', kept: [{ severity: 'P1', title: 'service_role key passes the scan', where: 'rational-trains/ci/cloud-test.sh:52' }, { severity: 'P3', title: 'a typo', where: 'rational-trains/ci/report.mjs:5' }], dropped: [{ severity: 'P1', title: 'guard removed', cited: 'a.js:1', verdict: 'dropped: no quote' }], stray: [], changedRead: 3, readable: 3, seconds: 240, costUsd: 0.62, billing: 'subscription' };

test('Sonnet is a reviewer of its own: S rows, S verdicts, overlap with the others', () => {
  assert.deepEqual(parseVerdict('S1=real:fixed'), ['S1', { verdict: 'real', note: 'fixed' }]);
  assert.deepEqual(parseVerdict('SD1=unchecked'), ['SD1', { verdict: 'unchecked', note: '' }]);
  assert.deepEqual(parseVerdict('R2S1=false:no'), ['R2S1', { verdict: 'false', note: 'no' }]);
  const rows = findingsOf({ sonnet, gemini });
  assert.deepEqual(rows.map((r) => r.id), ['S1', 'S2', 'SD1', 'G1', 'GD1', 'GS1']);
  assert.deepEqual(rows.find((r) => r.id === 'S1').also, ['G1']);
  assert.deepEqual(rows.find((r) => r.id === 'G1').also, ['S1']);
});

test("a new car's report shows Sonnet and Gemini; an old one Codex and Gemini", () => {
  const rows = findingsOf({ sonnet, gemini });
  applyVerdicts(rows, {}, [['S1', { verdict: 'real', note: 'fixed' }], ['G1', { verdict: 'false', note: 'no' }]]);
  const body = renderCar({ pr: 480, head: HEAD, tests, sonnet, gemini, rows, version: '0.1.184' });
  assert.match(body, /^\| \| Sonnet 5\.6 \| Gemini \|$/m);
  assert.match(body, /\| cost \| \$0\.62 \(subscription\) \| \$0\.97 \(credits\) \|/);
  assert.match(body, /\| verified real \| \*\*1\*\* \| \*\*0\*\* \|/);
  assert.doesNotMatch(body, /Codex/);
  const data = JSON.parse(body.match(/<!-- car-report-data (\{[\s\S]*?\}) -->/)[1]);
  assert.deepEqual(data.reviewers, ['sonnet', 'gemini']);
  assert.equal(data.totals.sonnet.real, 1);
  const old = renderCar({ pr: 473, head: HEAD, tests, codex, gemini, rows: findingsOf({ codex, gemini }), version: '0.1.180' });
  assert.match(old, /^\| \| Sonnet 5\.6 \| Codex \| Gemini \|$/m, "a car from before #479 shows Sonnet's column: its review is the gate (#1567)");
  assert.doesNotMatch(old, /· round 1/, 'a Codex review alone takes no round');
  assert.match(renderCar({ pr: 481, head: HEAD, tests, sonnet, codex, gemini, rows: findingsOf({ sonnet, codex, gemini }), version: null }), /^\| \| Sonnet 5\.6 \| Codex \| Gemini \|$/m);
});

test('the train report adds up Sonnet, Codex and Gemini across old and new cars', () => {
  const s = (ran, real, f, cost) => ({ ran, kept: real + f, real, false: f, design: 0, pending: 0, both: 0, realCritical: 0, seconds: 120, costUsd: cost });
  const oldCar = { pr: 1, tests: { verdict: 'PASSED', seconds: 90, costUsd: 0.2 }, codex: s(true, 2, 0, 0.4), gemini: s(true, 1, 1, 0.5), findings: [] };
  const newCar = { pr: 2, tests: { verdict: 'PASSED', seconds: 90, costUsd: 0.2 }, totals: { sonnet: s(true, 3, 1, 0.6), codex: s(false, 0, 0, 0), gemini: s(true, 0, 2, 0.5) }, findings: [] };
  const body = renderTrain([oldCar, newCar]);
  assert.match(body, /^\| \| Sonnet 5\.6 \| Codex \| Gemini \|$/m);
  assert.match(body, /\| cars reviewed \| 1 \| 1 \| 2 \|/);
  assert.match(body, /\| verified real \| \*\*3\*\* \| \*\*2\*\* \| \*\*1\*\* \|/);
  assert.match(body, /\| cost \| \$0\.60 \(subscription\) \| \$0\.40 \(platform key\) \| \$1\.00 \(credits\) \|/);
});

test("a late Gemini review's overlap is measured against Sonnet's places too", () => {
  const round1 = { head: 'b'.repeat(40), sonnet: { ran: true, kept: 1, real: 0, false: 0, design: 0, pending: 1, both: 0, seconds: 200, costUsd: 0.5 }, gemini: { ran: false }, places: [{ id: 'S1', where: 'rational-trains/ci/cloud-test.sh:52', model: 'Sonnet', matched: false }] };
  const lateG = { ...gemini, head: 'b'.repeat(40) };
  const lateRows = findingsOf({ gemini: lateG }, 'R1');
  for (const r of lateRows) r.also = r.kind === 'kept' && r.where === 'rational-trains/ci/cloud-test.sh:40' ? ['R1S1'] : [];
  applyVerdicts(lateRows, {}, []);
  const body = renderCar({ pr: 482, head: HEAD, tests, sonnet: null, gemini: null, rows: [], version: null, earlier: [round1], late: [{ index: 0, round: round1, gemini: lateG, rows: lateRows }] });
  assert.match(body, /\| R1G1 \| P2 \|/);
  assert.match(body, /\| round \| Sonnet kept \/ real \/ false \| Gemini kept \/ real \/ false \|/);
});

test("a round's places leave out stale reviews and matches against them", async () => {
  const { roundPlaces } = await import('../car-report.mjs');
  const staleCodex = { ...codex, merge: 'f'.repeat(40) };
  const rows = findingsOf({ sonnet, codex: staleCodex });
  const now = { sonnet: { ran: true }, codex: { ran: false }, gemini: { ran: false } };
  const places = roundPlaces(rows, now);
  assert.deepEqual(places.map((p) => p.model), ['Sonnet', 'Sonnet']);
  // S1 (rational-trains/ci/cloud-test.sh:52) is within the window of the stale C1 (:62), which must not count.
  assert.equal(places.find((p) => p.id === 'S1').matched, false);
});

test('a current finding does not overlap a stale one', () => {
  const staleSonnet = { ...sonnet, head: 'f'.repeat(40), kept: [{ severity: 'P2', title: 'near G1', where: 'rational-trains/ci/cloud-test.sh:41' }], dropped: [] };
  const rows = findingsOf({ sonnet: staleSonnet, gemini });
  assert.deepEqual(rows.find((r) => r.id === 'G1').also, ['S1']);
  applyVerdicts(rows, {}, []);
  const body = renderCar({ pr: 483, head: HEAD, tests, sonnet: staleSonnet, gemini, rows, version: null });
  assert.doesNotMatch(body, /G1 = S1/);
  const data = JSON.parse(body.match(/<!-- car-report-data (\{[\s\S]*?\}) -->/)[1]);
  assert.equal(data.gemini.both, 0);
});

test('an earlier head of this PR, reviewed before its fix, becomes its own round', () => {
  const OLD = 'a'.repeat(40);
  const NEW = 'b'.repeat(40);
  const view = { headRefName: 'feat/1-x', headRefOid: NEW, title: 'v0.1.1.0 feat: x (#1)', commits: [{ oid: OLD }, { oid: NEW }] };
  assert.deepEqual(earlierHeads(view, [OLD, NEW]), [OLD]);
  assert.deepEqual(earlierHeads(view, ['c'.repeat(40)]), [], 'another PR’s commit is not this one’s round');
  assert.deepEqual(earlierHeads(view, [OLD], [{ head: OLD }]), [], 'a saved round is kept as it is');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'car-report-'));
  const before = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = dir;
  try {
    const reviews = path.join(dir, 'rt-reviews');
    fs.mkdirSync(path.join(reviews, 'sonnet-7', 'pr-7'), { recursive: true });
    const finding = { severity: 'P2', title: 'a real thing', where: 'a.js:1', text: 'x' };
    fs.writeFileSync(path.join(reviews, 'sonnet-7', 'pr-7', 'result.json'), JSON.stringify({ kind: 'claude-review', model: 'claude-sonnet-5-5', head: OLD, gate: 'PASS', kept: [finding], dropped: [], stray: [], changedRead: 1, costUsd: 0.1, seconds: 10 }));
    fs.writeFileSync(path.join(reviews, 'verdicts-7.json'), JSON.stringify({ S1: { verdict: 'real', note: 'fixed later', title: finding.title, where: finding.where, head: OLD } }));
    const kept = saveEarlierRounds({ pr: 7, view: { ...view, headRefOid: NEW } });
    assert.deepEqual(kept, [OLD]);
    const rounds = JSON.parse(fs.readFileSync(path.join(reviews, 'rounds-7.json'), 'utf8'));
    assert.equal(rounds.length, 1);
    assert.equal(rounds[0].head, OLD);
    assert.equal(rounds[0].sonnet.ran, true);
    assert.deepEqual(rounds[0].findings.map((f) => [f.id, f.verdict]), [['S1', 'real']]);
    assert.deepEqual(saveEarlierRounds({ pr: 7, view: { ...view, headRefOid: NEW } }), []);
  } finally {
    if (before === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('earlier rounds keep commit order, and a first review survives a second one', () => {
  const H1 = '1'.repeat(40);
  const H2 = '2'.repeat(40);
  const H3 = '3'.repeat(40);
  const view = { headRefName: 'feat/9-x', headRefOid: H3, title: 'v0.1.1.0 feat: x (#9)', commits: [{ oid: H1 }, { oid: H2 }, { oid: H3 }] };
  assert.deepEqual(earlierHeads(view, [H2, H1, H2]), [H1, H2]);
  assert.deepEqual(inCommitOrder([{ head: H2 }, { head: 'f'.repeat(40) }, { head: H1 }], view).map((r) => r.head[0]), ['1', '2', 'f']);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'car-report-'));
  const before = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = dir;
  try {
    const reviews = path.join(dir, 'rt-reviews');
    const sonnetDir = path.join(reviews, 'sonnet-9', 'pr-9');
    fs.mkdirSync(sonnetDir, { recursive: true });
    const review = (head, title) => ({ kind: 'claude-review', model: 'claude-sonnet-5-5', head, gate: 'PASS', kept: [{ severity: 'P2', title, where: 'a.js:1', text: 'x' }], dropped: [], stray: [], changedRead: 1, costUsd: 0.1, seconds: 10 });
    fs.writeFileSync(path.join(sonnetDir, `result-${H1}.json`), JSON.stringify(review(H1, 'first')));
    fs.writeFileSync(path.join(sonnetDir, `result-${H2}.json`), JSON.stringify(review(H2, 'second')));
    fs.writeFileSync(path.join(sonnetDir, 'result.json'), JSON.stringify(review(H2, 'second')));
    assert.deepEqual(saveEarlierRounds({ pr: 9, view }), [H1, H2]);
    const rounds = JSON.parse(fs.readFileSync(path.join(reviews, 'rounds-9.json'), 'utf8'));
    assert.deepEqual(rounds.map((r) => [r.head[0], r.findings[0]?.title]), [['1', 'first'], ['2', 'second']]);
  } finally {
    if (before === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a verdict given after the round was saved moves the round counts, a late Gemini excepted', () => {
  const head = 'd'.repeat(40);
  const round = {
    head,
    sonnet: { ran: true, kept: 1, real: 0, pending: 1 },
    gemini: { ran: true, late: true, kept: 1, real: 1, pending: 0 },
    findings: [{ id: 'S1', model: 'Sonnet', kind: 'kept', severity: 'P1', title: 't', where: 'a.js:1', verdict: 'pending', note: '', also: [] }],
  };
  const changed = refreshRounds([round], { S1: { verdict: 'real', note: 'fixed', title: 't', where: 'a.js:1', head } });
  assert.equal(changed, true);
  assert.deepEqual([round.sonnet.real, round.sonnet.pending, round.sonnet.realCritical], [1, 0, 1]);
  assert.deepEqual([round.gemini.real, round.gemini.pending], [1, 0], 'a late Gemini keeps its own counts');
});

test('counts that disagree with a round’s findings are mended without a new verdict', () => {
  const head = 'e'.repeat(40);
  const round = { head, gemini: { ran: true, kept: 1, real: 0, pending: 1 }, findings: [{ id: 'G1', model: 'Gemini', kind: 'kept', severity: 'P2', title: 't', where: 'a.js:1', verdict: 'real', note: '', also: [] }] };
  assert.equal(refreshRounds([round], {}), true);
  assert.deepEqual([round.gemini.real, round.gemini.pending], [1, 0]);
  assert.equal(refreshRounds([round], {}), false, 'and nothing to do the second time');
});

test('round 3 of 3 carries the last-round rule, and earlier rounds read n / 3', () => {
  const r = (head) => ({ head, sonnet: { ran: true, kept: 1, real: 1, false: 0, design: 0, pending: 0, realCritical: 0, both: 0, seconds: 60, costUsd: 0.2 } });
  const sonnet = { kind: 'claude-review', head: HEAD, gate: 'PASS (no findings)', kept: [], dropped: [], stray: [], changedRead: 2, readable: 2, seconds: 50, costUsd: 0.1 };
  const body = renderCar({ pr: 600, head: HEAD, tests, sonnet, gemini: null, rows: findingsOf({ sonnet }), version: '0.1.239', earlier: [r('1'.repeat(40)), r('2'.repeat(40))] });
  assert.match(body, /### Car report: PR #600 · v0\.1\.239 · round 3 \/ 3 · `abc1234`/);
  assert.match(body, /\*\*Round 3 \/ 3\*\*, the last round: a verified real P1 blocks, and a P2 that is the car's own regression or in its subject \(#2164\); another P2 goes to the known-issues issue, P3 only if it fails silently\./);
  assert.match(body, /\| 1 \/ 3 at `1111111` \|/);
  assert.match(body, /\| 2 \/ 3 at `2222222` \|/);
  const two = renderCar({ pr: 600, head: HEAD, tests, sonnet, gemini: null, rows: findingsOf({ sonnet }), version: '0.1.239', earlier: [r('1'.repeat(40))] });
  assert.doesNotMatch(two, /the last round/);
});

test('saveEarlierRounds refuses to keep a fourth round', () => {
  const heads = ['1', '2', '3', '4', '5'].map((c) => c.repeat(40));
  const view = { headRefName: 'feat/8-x', headRefOid: heads[4], title: 'v0.1.1.0 feat: x (#8)', commits: heads.map((oid) => ({ oid })) };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'car-report-'));
  const before = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = dir;
  try {
    const sonnetDir = path.join(dir, 'rt-reviews', 'sonnet-8', 'pr-8');
    fs.mkdirSync(sonnetDir, { recursive: true });
    for (const head of heads.slice(0, 4)) fs.writeFileSync(path.join(sonnetDir, `result-${head}.json`), JSON.stringify({ kind: 'claude-review', head, gate: 'PASS', kept: [{ severity: 'P2', title: `t${head[0]}`, where: 'a.js:1' }], dropped: [], stray: [], changedRead: 1, seconds: 10, costUsd: 0.1 }));
    assert.throws(() => saveEarlierRounds({ pr: 8, view }), /there is no round 4 \(#600\)[\s\S]*result-4{40}\.json/);
    const rounds = JSON.parse(fs.readFileSync(path.join(dir, 'rt-reviews', 'rounds-8.json'), 'utf8'));
    assert.deepEqual(rounds.map((x) => x.head[0]), ['1', '2', '3'], 'the three rounds before it are kept');
  } finally {
    if (before === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Known issues lines are verified rows of their own, kept with their round', () => {
  const sonnet = { kind: 'claude-review', head: HEAD, gate: 'PASS', kept: [{ severity: 'P2', title: 'a real thing', where: 'a.js:1' }], knownIssues: ['`b.js:7` wraps at 360px', 'a hallucinated helper'], dropped: [], stray: [], changedRead: 1, readable: 1, seconds: 10, costUsd: 0.1 };
  const gem = { ...gemini, kept: [], dropped: [], stray: [], sideNotes: '## Known issues\n- the caption is grey\n' };
  const known = knownOf({ sonnet, gemini: gem });
  assert.deepEqual(known.map((k) => [k.id, k.where, k.kind]), [['SK1', 'b.js:7', 'known'], ['SK2', '(no place named)', 'known'], ['GK1', '(no place named)', 'known']]);
  assert.deepEqual(parseVerdict('SK2=false:no such helper'), ['SK2', { verdict: 'false', note: 'no such helper' }]);
  assert.deepEqual(parseVerdict('R1GK1=real')[0], 'R1GK1');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'car-report-'));
  try {
    fs.mkdirSync(path.join(dir, 'sonnet-5', 'pr-5'), { recursive: true });
    const files = { sonnet: path.join(dir, 's.json'), gemini: path.join(dir, 'g.json'), codex: path.join(dir, 'none.json'), tests: path.join(dir, 'none.json') };
    fs.writeFileSync(files.sonnet, JSON.stringify(sonnet));
    fs.writeFileSync(files.gemini, JSON.stringify(gem));
    const before = process.env.XDG_CACHE_HOME;
    process.env.XDG_CACHE_HOME = dir;
    try {
      const view = { headRefName: 'feat/5-x', headRefOid: HEAD };
      const car = buildCar({ pr: 5, view, a: { ...files, verdict: ['S1=real:fixed', 'SK1=real:read b.js:7', 'SK2=false:no such helper'] } });
      assert.match(car.body, /\*\*Known issues the reviewers listed\*\*/);
      assert.match(car.body, /\| SK2 \| 1 \/ 3 \| Sonnet \| ` a hallucinated helper ` \| ` \(no place named\) ` \| false: no such helper \|/);
      assert.match(car.body, /\| GK1 \| 1 \/ 3 \| Gemini \| ` the caption is grey ` \| ` \(no place named\) ` \| pending \|/);
      assert.deepEqual([car.now.sonnet.kept, car.now.sonnet.real, car.now.sonnet.false], [1, 1, 0]);
      const round = car.rounds.at(-1);
      assert.deepEqual(round.findings.map((f) => f.id), ['S1']);
      assert.deepEqual(round.known.map((k) => [k.id, k.verdict]), [['SK1', 'real'], ['SK2', 'false'], ['GK1', 'pending']]);
      assert.equal(refreshRounds([round], { GK1: { verdict: 'false', note: 'it is gold', title: 'the caption is grey', where: '(no place named)', head: HEAD } }), true);
      assert.equal(round.known[2].verdict, 'false');
      // protects: a known line's later verdict never moves the round's counts (review_runs, totals)
      assert.deepEqual([round.gemini.kept, round.gemini.false, round.sonnet.kept, round.sonnet.real, round.sonnet.false], [0, 0, 1, 1, 0]);
    } finally {
      if (before === undefined) delete process.env.XDG_CACHE_HOME;
      else process.env.XDG_CACHE_HOME = before;
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a late Gemini review's Known issues lines are judged in its round and can be filed", async () => {
  const { findItem, refusal } = await import('../known-issue.mjs');
  const H1 = '1'.repeat(40);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'car-report-'));
  const before = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = dir;
  try {
    const reviews = path.join(dir, 'rt-reviews');
    fs.mkdirSync(reviews, { recursive: true });
    const sonnetStats = { ran: true, kept: 0, real: 0, false: 0, design: 0, pending: 0, realCritical: 0, both: 0, seconds: 10, costUsd: 0.1 };
    fs.writeFileSync(path.join(reviews, 'rounds-9.json'), JSON.stringify([{ head: H1, recordedAt: '2026-10-08T00:00:00.000Z', sonnet: sonnetStats, places: [], findings: [], known: [] }]));
    fs.writeFileSync(path.join(reviews, `gemini-9-${H1}.json`), JSON.stringify({ head: H1, gate: 'PASS', kept: [], dropped: [], stray: [], sideNotes: '## Needs a test\n- not this\n## Known issues\n- x.js:4 the caption is grey\n', seconds: 300, costUsd: 0.5 }));
    const sonnet = { kind: 'claude-review', head: HEAD, gate: 'PASS', kept: [], knownIssues: [], dropped: [], stray: [], changedRead: 1, readable: 1, seconds: 10, costUsd: 0.1 };
    const files = { sonnet: path.join(dir, 's.json'), gemini: path.join(dir, 'none.json'), codex: path.join(dir, 'none.json'), tests: path.join(dir, 'none.json') };
    fs.writeFileSync(files.sonnet, JSON.stringify(sonnet));
    const car = buildCar({ pr: 9, view: { headRefName: 'feat/9-x', headRefOid: HEAD }, a: { ...files, verdict: ['R1GK1=real:read x.js:4'] } });
    assert.match(car.body, /Gemini, landed late, for round 1 \/ 3 at `1111111`:\*\* ` PASS ` · 1 to judge/);
    assert.match(car.body, /\| R1GK1 \| P3 \| ` x\.js:4 the caption is grey ` \(a "Known issues" line\) \| ` x\.js:4 ` \| real: read x\.js:4 \|/);
    assert.deepEqual([car.store.R1GK1.verdict, car.store.R1GK1.head], ['real', H1]);
    assert.deepEqual([car.rounds[0].gemini.kept, car.rounds[0].gemini.real, car.rounds[0].gemini.late], [0, 0, true]);
    const item = findItem('R1GK1', { rounds: car.rounds, store: car.store });
    assert.deepEqual([item.model, item.kind, item.severity, item.round, item.head, item.verdict], ['Gemini', 'known', 'P3', 1, H1, 'real']);
    assert.equal(refusal('R1GK1', item), null);
  } finally {
    if (before === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a stale review's Known issues lines stay out of this head's report and round", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'car-report-'));
  const before = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = dir;
  try {
    const sonnet = { kind: 'claude-review', head: HEAD, gate: 'PASS', kept: [], knownIssues: ['a.js:2 the current line'], dropped: [], stray: [], changedRead: 1, readable: 1, seconds: 10, costUsd: 0.1 };
    const staleGemini = { ...gemini, head: 'f'.repeat(40), kept: [], dropped: [], stray: [], sideNotes: '## Known issues\n- stale.js:9 the stale line\n' };
    const files = { sonnet: path.join(dir, 's.json'), gemini: path.join(dir, 'g.json'), codex: path.join(dir, 'none.json'), tests: path.join(dir, 'none.json') };
    fs.writeFileSync(files.sonnet, JSON.stringify(sonnet));
    fs.writeFileSync(files.gemini, JSON.stringify(staleGemini));
    const car = buildCar({ pr: 6, view: { headRefName: 'feat/6-x', headRefOid: HEAD }, a: files });
    assert.match(car.body, /\| SK1 \| 1 \/ 3 \| Sonnet \| ` a\.js:2 the current line ` \|/);
    assert.doesNotMatch(car.body, /the stale line/);
    assert.deepEqual(car.now.known.map((k) => k.id), ['SK1']);
    assert.deepEqual(car.rounds.at(-1).known.map((k) => k.id), ['SK1']);
  } finally {
    if (before === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("an earlier round's item takes a verdict by its R<n> id, and its known lines stay shown", () => {
  const H1 = '1'.repeat(40);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'car-report-'));
  const before = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = dir;
  try {
    const reviews = path.join(dir, 'rt-reviews');
    fs.mkdirSync(reviews, { recursive: true });
    const line = { id: 'SK1', model: 'Sonnet', kind: 'known', severity: 'P3', title: 'b.js:7 wraps at 360px', where: 'b.js:7', verdict: 'false', note: 'misread', also: [] };
    const finding = { id: 'S1', model: 'Sonnet', kind: 'kept', severity: 'P2', title: 'a real thing', where: 'a.js:1', verdict: 'pending', note: '', also: [] };
    const sonnetStats = { ran: true, kept: 1, real: 0, false: 0, design: 0, pending: 1, realCritical: 0, both: 0, seconds: 10, costUsd: 0.1 };
    fs.writeFileSync(path.join(reviews, 'rounds-4.json'), JSON.stringify([{ head: H1, recordedAt: '2026-10-08T00:00:00.000Z', sonnet: sonnetStats, places: [], findings: [finding], known: [line] }]));
    fs.writeFileSync(path.join(reviews, 'verdicts-4.json'), JSON.stringify({ SK1: { verdict: 'false', note: 'misread', title: line.title, where: line.where, head: H1 } }));
    const sonnet = { kind: 'claude-review', head: HEAD, gate: 'PASS', kept: [], knownIssues: ['c.js:3 another line'], dropped: [], stray: [], changedRead: 1, readable: 1, seconds: 10, costUsd: 0.1 };
    const files = { sonnet: path.join(dir, 's.json'), gemini: path.join(dir, 'none.json'), codex: path.join(dir, 'none.json'), tests: path.join(dir, 'none.json') };
    fs.writeFileSync(files.sonnet, JSON.stringify(sonnet));
    const view = { headRefName: 'feat/4-x', headRefOid: HEAD };
    const car = buildCar({ pr: 4, view, a: { ...files, verdict: ['R1SK1=real:read b.js:7 again', 'R1S1=real:fixed in 2222222'] } });
    assert.deepEqual([car.rounds[0].known[0].verdict, car.rounds[0].known[0].note], ['real', 'read b.js:7 again']);
    assert.deepEqual([car.rounds[0].sonnet.real, car.rounds[0].sonnet.pending], [1, 0], 'the round recounts its own finding');
    assert.equal(car.store.SK1, undefined, "round 2's SK1 took the bare id; round 1's old store verdict is gone");
    assert.match(car.body, /\| R1SK1 \| 1 \/ 3 \| Sonnet \| ` b\.js:7 wraps at 360px ` \| ` b\.js:7 ` \| real: read b\.js:7 again \|/);
    assert.match(car.body, /\| SK1 \| 2 \/ 3 \| Sonnet \| ` c\.js:3 another line ` \|/);
    fs.writeFileSync(path.join(reviews, 'rounds-4.json'), JSON.stringify(car.rounds));
    fs.writeFileSync(path.join(reviews, 'verdicts-4.json'), JSON.stringify(car.store));
    const again = buildCar({ pr: 4, view, a: files });
    assert.equal(again.rounds[0].known[0].verdict, 'real');
    const own = buildCar({ pr: 4, view, a: { ...files, verdict: ['R2SK1=real:read c.js:3'] } });
    assert.equal(own.rounds[1].known[0].verdict, 'real');
    assert.equal(own.rounds[0].known[0].verdict, 'real', "round 1's line keeps its own verdict");
    assert.throws(() => buildCar({ pr: 4, view, a: { ...files, verdict: ['R2SK9=real'] } }), /no SK9/);
  } finally {
    if (before === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a refusal lists the refused head's cached results only", () => {
  const H4 = '4'.repeat(40);
  const H3 = '3'.repeat(40);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'car-report-'));
  const before = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = dir;
  try {
    const reviews = path.join(dir, 'rt-reviews');
    const sonnetDir = path.join(reviews, 'sonnet-3', 'pr-3');
    fs.mkdirSync(sonnetDir, { recursive: true });
    fs.writeFileSync(path.join(sonnetDir, 'result.json'), JSON.stringify({ head: H4 }));
    fs.writeFileSync(path.join(sonnetDir, `result-${H4}.json`), JSON.stringify({ head: H4 }));
    fs.writeFileSync(path.join(sonnetDir, `result-${H3}.json`), JSON.stringify({ head: H3 }));
    fs.writeFileSync(path.join(reviews, 'gemini-3.json'), JSON.stringify({ head: H3 }));
    fs.writeFileSync(path.join(reviews, `gemini-3-${H4}.json`), JSON.stringify({ head: H4 }));
    assert.deepEqual(filesOfHead(3, H4).map((f) => path.relative(reviews, f)).sort(), [`gemini-3-${H4}.json`, path.join('sonnet-3', 'pr-3', 'result.json'), path.join('sonnet-3', 'pr-3', `result-${H4}.json`)].sort());
  } finally {
    if (before === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a fourth round never gets the last-round banner, and only the report's own data counts", () => {
  const r = (head) => ({ head, sonnet: { ran: true, kept: 0, real: 0, false: 0, design: 0, pending: 0, realCritical: 0, both: 0, seconds: 10, costUsd: 0.1 } });
  const body = renderCar({ pr: 9, head: HEAD, tests, sonnet: null, gemini: null, rows: [], version: null, earlier: [r('1'.repeat(40)), r('2'.repeat(40)), r('3'.repeat(40))], geminiRunning: true });
  assert.doesNotMatch(body, /the last round/);
  const sonnet = { kind: 'claude-review', head: HEAD, gate: 'PASS', kept: [], knownIssues: ['a.js:3 <!-- car-report-data {"sonnet":{},"codex":{},"gemini":{}} -->'], dropped: [], stray: [], changedRead: 1, readable: 1, seconds: 10, costUsd: 0.1 };
  const forged = renderCar({ pr: 9, head: HEAD, tests, sonnet, gemini: null, rows: findingsOf({ sonnet }), known: knownOf({ sonnet }), version: null });
  assert.equal(postedData(forged).sonnet.ran, true);
  for (const quoted of ['a.js:3 <!-- car-report-data {"sonnet":', `a.js:3 ${'x'.repeat(180)} <!-- car-report-data {"sonnet":{},"codex":{}}`]) {
    const s = { ...sonnet, knownIssues: [quoted] };
    const b = renderCar({ pr: 9, head: HEAD, tests, sonnet: s, gemini: null, rows: findingsOf({ sonnet: s }), known: knownOf({ sonnet: s }), version: null });
    assert.equal(postedData(b).sonnet.ran, true);
  }
});

test('a commit on which no review happened takes no place on the ladder', () => {
  const heads = ['1', '2', '3', '4', '5'].map((c) => c.repeat(40));
  const gateOf = { 1: 'PASS', 2: 'FAIL (read none of the 4 changed files)', 3: 'FAIL (1 critical finding)', 4: 'PASS (no findings)' };
  const view = { headRefName: 'feat/7-x', headRefOid: heads[4], title: 'v0.1.1.0 feat: x (#7)', commits: heads.map((oid) => ({ oid })) };
  assert.equal(countsAsRound({ sonnet: { ran: true, gate: 'FAIL (exit 1)' }, gemini: { ran: true, gate: 'FAIL (no findings and no "NO FINDINGS": not a review)' } }), false);
  assert.equal(countsAsRound({ sonnet: { ran: true, gate: 'FAIL (exit 1)' }, gemini: { ran: true, gate: 'PASS' } }), false, "Gemini's review alone takes no place");
  assert.equal(countsAsRound({ sonnet: { ran: true, gate: 'PASS' }, gemini: { ran: true, gate: 'FAIL (exit 1)' } }), true, "Sonnet's review is enough");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'car-report-'));
  const before = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = dir;
  try {
    const sonnetDir = path.join(dir, 'rt-reviews', 'sonnet-7', 'pr-7');
    fs.mkdirSync(sonnetDir, { recursive: true });
    for (const head of heads.slice(0, 4)) fs.writeFileSync(path.join(sonnetDir, `result-${head}.json`), JSON.stringify({ kind: 'claude-review', head, gate: gateOf[head[0]], kept: [], dropped: [], stray: [], changedRead: 1, seconds: 10, costUsd: 0.1 }));
    assert.deepEqual(saveEarlierRounds({ pr: 7, view }).map((h) => h[0]), ['1', '2', '3', '4'], 'four commits saved, no refusal');
    const rounds = JSON.parse(fs.readFileSync(path.join(dir, 'rt-reviews', 'rounds-7.json'), 'utf8'));
    assert.deepEqual(ladderNumbers(rounds), [1, null, 2, 3]);
    const body = renderCar({ pr: 7, head: heads[4], tests, sonnet: null, gemini: null, rows: [], version: null, earlier: rounds });
    assert.match(body, /\| – \(no review\) at `2222222` \|/);
    const lateG = { head: heads[2], gate: 'PASS', kept: [], dropped: [], stray: [], seconds: 1, costUsd: 0 };
    const late = renderCar({ pr: 7, head: heads[4], tests, sonnet: null, gemini: null, rows: [], version: null, earlier: rounds, late: [{ index: 2, round: rounds[2], gemini: lateG, rows: [], known: [] }] });
    assert.match(late, /Gemini, landed late, for round 2 \/ 3 at `3333333`/);
    assert.match(body, /\| 3 \/ 3 at `4444444` \|/);
  } finally {
    if (before === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Sonnet's earlier rounds survive the next run and complete a saved round", async () => {
  const { keepPerHead } = await import('../lib/pr-checkout.mjs');
  const H1 = '1'.repeat(40);
  const H2 = '2'.repeat(40);
  const view = { headRefName: 'feat/9-x', headRefOid: H2, title: 'v0.1.1.0 feat: x (#9)', commits: [{ oid: H1 }, { oid: H2 }] };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'car-report-'));
  const before = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = dir;
  try {
    const reviews = path.join(dir, 'rt-reviews');
    const out = path.join(reviews, 'sonnet-9');
    fs.mkdirSync(path.join(out, 'pr-9'), { recursive: true });
    const sonnet = { kind: 'claude-review', model: 'claude-sonnet-5-5', head: H1, gate: 'PASS', kept: [{ severity: 'P2', title: 'the first one', where: 'a.js:1', text: 'x' }], dropped: [], stray: [], changedRead: 1, costUsd: 0.1, seconds: 10 };
    const file = keepPerHead(out, 'sonnet', 9, sonnet);
    assert.equal(file, path.join(reviews, `sonnet-9-${H1}.json`));
    fs.rmSync(out, { recursive: true, force: true });
    assert.ok(fs.existsSync(file), 'the per-head copy is not in the folder the next run replaces');
    assert.equal(keepPerHead(out, 'sonnet', 9, { head: 'not-a-sha' }), null);

    fs.renameSync(file, `${file}.later`);
    fs.writeFileSync(path.join(reviews, `gemini-9-${H1}.json`), JSON.stringify({ head: H1, gate: 'PASS', kept: [{ severity: 'P2', title: 'a gemini one', where: 'b.js:2', text: 'y' }], dropped: [], stray: [], seconds: 200, costUsd: 0.4 }));
    fs.writeFileSync(path.join(reviews, 'verdicts-9.json'), JSON.stringify({ G1: { verdict: 'real', note: 'fixed later', title: 'a gemini one', where: 'b.js:2', head: H1 } }));
    assert.deepEqual(saveEarlierRounds({ pr: 9, view }), [H1]);
    let rounds = JSON.parse(fs.readFileSync(path.join(reviews, 'rounds-9.json'), 'utf8'));
    assert.deepEqual([rounds.length, Boolean(rounds[0].sonnet?.ran), rounds[0].gemini.ran], [1, false, true]);
    assert.deepEqual(saveEarlierRounds({ pr: 9, view }), [], 'nothing new: the saved round stays');

    const laterG1 = { verdict: 'false', note: 'not so', title: 'a later one', where: 'c.js:3', head: H2 };
    fs.writeFileSync(path.join(reviews, 'verdicts-9.json'), JSON.stringify({ G1: laterG1 }));

    fs.renameSync(`${file}.later`, file);
    assert.deepEqual(saveEarlierRounds({ pr: 9, view }), [H1]);
    rounds = JSON.parse(fs.readFileSync(path.join(reviews, 'rounds-9.json'), 'utf8'));
    assert.equal(rounds.length, 1, 'rebuilt, not added');
    assert.equal(rounds[0].sonnet.ran, true);
    const by = Object.fromEntries(rounds[0].findings.map((f) => [f.id, f.verdict]));
    assert.deepEqual([by.S1, by.G1], ['pending', 'real']);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(reviews, 'verdicts-9.json'), 'utf8')), { G1: laterG1 }, "the later round's verdict is not dropped");
    assert.deepEqual(saveEarlierRounds({ pr: 9, view }), [], 'complete now: kept as it is');

    const H0 = '0'.repeat(40);
    const v0 = { ...view, commits: [{ oid: H0 }, ...view.commits] };
    rounds = JSON.parse(fs.readFileSync(path.join(reviews, 'rounds-9.json'), 'utf8'));
    fs.writeFileSync(path.join(reviews, 'rounds-9.json'), JSON.stringify([{ ...rounds[0], head: H0, gemini: { ran: false }, findings: rounds[0].findings.filter((f) => f.model !== 'Gemini') }, ...rounds]));
    fs.writeFileSync(path.join(reviews, `gemini-9-${H0}.json`), JSON.stringify({ head: H0, gate: 'PASS', kept: [], dropped: [], stray: [], seconds: 1, costUsd: 0 }));
    assert.deepEqual(saveEarlierRounds({ pr: 9, view: v0 }), [], 'a late Gemini review is left to the late path');

    const H5 = '5'.repeat(40);
    const v5 = { ...view, commits: [{ oid: H5 }, { oid: H2 }] };
    const lateGemini = { ran: true, late: true, kept: 1, real: 1 };
    fs.writeFileSync(path.join(reviews, 'rounds-9.json'), JSON.stringify([{ head: H5, recordedAt: '2026-10-09T00:00:00.000Z', sonnet: { ran: false }, gemini: lateGemini, places: [], findings: [], known: [] }]));
    fs.writeFileSync(path.join(reviews, `gemini-9-${H5}.json`), JSON.stringify({ head: H5, gate: 'PASS', kept: [{ severity: 'P2', title: 'late one', where: 'd.js:4', text: 'z' }], dropped: [], stray: [], seconds: 1, costUsd: 0 }));
    fs.writeFileSync(path.join(reviews, 'verdicts-9.json'), JSON.stringify({ R1G1: { verdict: 'real', note: 'n', title: 'late one', where: 'd.js:4', head: H5 } }));
    fs.writeFileSync(path.join(reviews, `sonnet-9-${H5}.json`), JSON.stringify({ ...sonnet, head: H5 }));
    fs.writeFileSync(path.join(reviews, `sonnet-9-${'6'.repeat(40)}.json`), '{ not json');
    assert.deepEqual(saveEarlierRounds({ pr: 9, view: v5 }), [H5]);
    const [r5] = JSON.parse(fs.readFileSync(path.join(reviews, 'rounds-9.json'), 'utf8'));
    assert.deepEqual(r5.gemini, lateGemini, 'still late, its numbers as they were');
    assert.equal(r5.sonnet.ran, true);
    assert.deepEqual(r5.findings.map((f) => [f.id, f.model, f.verdict]), [['S1', 'Sonnet', 'pending']]);
    assert.equal(JSON.parse(fs.readFileSync(path.join(reviews, 'verdicts-9.json'), 'utf8')).R1G1.verdict, 'real');
    assert.deepEqual(saveEarlierRounds({ pr: 9, view: v5 }), [], 'complete now; a corrupt file is not a reviewer');
  } finally {
    if (before === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a completed round is relinked, and a failed attempt replaced', async () => {
  const { relinkRound } = await import('../car-report.mjs');
  const round = { head: 'h', sonnet: { ran: true, gate: 'PASS', both: 0 }, gemini: { ran: true, gate: 'PASS', both: 0 }, places: [{ id: 'S1', model: 'Sonnet', where: 'a.js:11', matched: false }], findings: [
    { id: 'G1', model: 'Gemini', kind: 'kept', severity: 'P2', title: 'g', where: 'a.js:10', also: [] },
    { id: 'S1', model: 'Sonnet', kind: 'kept', severity: 'P2', title: 's', where: 'a.js:11', also: [] },
    { id: 'S2', model: 'Sonnet', kind: 'kept', severity: 'P2', title: 'far', where: 'a.js:90', also: [] },
  ] };
  relinkRound(round);
  assert.deepEqual(round.findings.map((f) => f.also), [['S1'], ['G1'], []]);
  assert.deepEqual([round.sonnet.both, round.gemini.both, round.places[0].matched], [1, 1, true]);

  const H1 = '1'.repeat(40);
  const H2 = '2'.repeat(40);
  const view = { headRefName: 'feat/9-x', headRefOid: H2, title: 'v0.1.1.0 feat: x (#9)', commits: [{ oid: H1 }, { oid: H2 }] };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'car-report-'));
  const before = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = dir;
  try {
    const reviews = path.join(dir, 'rt-reviews');
    fs.mkdirSync(reviews, { recursive: true });
    fs.writeFileSync(path.join(reviews, 'rounds-9.json'), JSON.stringify([{ head: H1, recordedAt: 't', sonnet: { ran: true, gate: 'FAIL (empty answer)' }, gemini: { ran: true, gate: 'PASS', both: 0 }, places: [], findings: [{ id: 'G1', model: 'Gemini', kind: 'kept', severity: 'P2', title: 'g', where: 'a.js:10', verdict: 'real', note: '', also: [] }], known: [] }]));
    fs.writeFileSync(path.join(reviews, `gemini-9-${H1}.json`), JSON.stringify({ head: H1, gate: 'PASS', kept: [{ severity: 'P2', title: 'g', where: 'a.js:10', text: 'x' }], dropped: [], stray: [], seconds: 1, costUsd: 0 }));
    fs.writeFileSync(path.join(reviews, `sonnet-9-${H1}.json`), JSON.stringify({ kind: 'claude-review', model: 'claude-sonnet-5-5', head: H1, gate: 'PASS', kept: [{ severity: 'P2', title: 's', where: 'a.js:11', text: 'y' }], dropped: [], stray: [], changedRead: 1, costUsd: 0.1, seconds: 10 }));
    assert.deepEqual(saveEarlierRounds({ pr: 9, view }), [H1]);
    const [r] = JSON.parse(fs.readFileSync(path.join(reviews, 'rounds-9.json'), 'utf8'));
    assert.equal(r.sonnet.gate, 'PASS', 'the good result replaced the failed attempt');
    assert.deepEqual(r.findings.map((f) => [f.id, f.verdict, f.also]), [['G1', 'real', ['S1']], ['S1', 'pending', ['G1']]]);
    assert.deepEqual([r.sonnet.both, r.gemini.both], [1, 1]);
    fs.writeFileSync(path.join(reviews, 'rounds-9.json'), JSON.stringify([{ head: H1, recordedAt: 't', sonnet: { ran: true, gate: 'FAIL (empty answer)' }, gemini: { ran: true, gate: 'PASS' }, places: [], findings: [], known: [] }]));
    fs.writeFileSync(path.join(reviews, `sonnet-9-${H1}.json`), JSON.stringify({ kind: 'claude-review', head: H1, gate: 'FAIL (empty answer)', kept: [], dropped: [], stray: [], changedRead: 0 }));
    assert.deepEqual(saveEarlierRounds({ pr: 9, view }), []);
    assert.deepEqual(saveEarlierRounds({ pr: 9, view }), [], 'and not on the next report either');
  } finally {
    if (before === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#971: a finding fixed in the next round still counts as real', async () => {
  const { pendingEarlier } = await import('../car-report.mjs');
  const A = 'a'.repeat(40); // round 1: Sonnet finds a P2
  const B = 'b'.repeat(40); // round 2: the fix, reviewed clean
  const C = 'c'.repeat(40); // the queue's merge of the branch: no review of its own
  const view = { headRefName: 'fix/963-x', headRefOid: C, title: 'fix: x (#963)', commits: [{ oid: A }, { oid: B }, { oid: C }] };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'car-report-971-'));
  const before = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = dir;
  try {
    const reviews = path.join(dir, 'rt-reviews');
    fs.mkdirSync(path.join(reviews, 'sonnet-63', 'pr-63'), { recursive: true });
    const finding = { severity: 'P2', title: 'a ticker-only resolve rewrites an admin mapping', where: 'index.ts:584', text: 'x' };
    const run = (head, kept) => ({ kind: 'claude-review', model: 'claude-sonnet-5-5', head, gate: kept.length ? 'PASS' : 'PASS (no findings)', kept, dropped: [], stray: [], changedRead: 1, readable: 1, costUsd: 0.3, seconds: 70 });
    fs.writeFileSync(path.join(reviews, `sonnet-63-${A}.json`), JSON.stringify(run(A, [finding])));
    fs.writeFileSync(path.join(reviews, `sonnet-63-${B}.json`), JSON.stringify(run(B, [])));
    fs.writeFileSync(path.join(reviews, 'sonnet-63', 'pr-63', 'result.json'), JSON.stringify(run(B, [])));
    const none = path.join(dir, 'none.json');
    const files = { tests: none, gemini: none, codex: none, deepseek: none };
    assert.deepEqual(saveEarlierRounds({ pr: 63, view }), [A, B]);
    const first = buildCar({ pr: 63, view, a: files });
    assert.match(first.body, /\*\*Earlier rounds' findings\*\* \(.*1 not verified yet\)/);
    assert.match(first.body, /\| R1S1 \| 1 \/ 3 \| Sonnet \| P2 \| ` a ticker-only resolve rewrites an admin mapping ` \| ` index\.ts:584 ` \| pending \|/);
    assert.deepEqual(pendingEarlier(first.rounds, C), ['R1S1']);
    const judged = buildCar({ pr: 63, view, a: { ...files, verdict: ['R1S1=real:fixed in bbbbbbb'] } });
    assert.equal(judged.rounds[0].sonnet.real, 1);
    assert.equal(postedData(judged.body).totals.sonnet.real, 1, "the car's totals count it");
    assert.match(judged.body, /\| R1S1 \| .* \| real: fixed in bbbbbbb \|/);
    assert.deepEqual(pendingEarlier(judged.rounds, C), []);
    assert.equal(judged.store.R1S1?.head, A, 'kept in the store under its own round');
    fs.writeFileSync(path.join(reviews, 'rounds-63.json'), JSON.stringify(judged.rounds));
    fs.writeFileSync(path.join(reviews, 'verdicts-63.json'), JSON.stringify(judged.store));
    assert.equal(postedData(buildCar({ pr: 63, view, a: files }).body).totals.sonnet.real, 1);
    fs.rmSync(path.join(reviews, 'rounds-63.json'));
    assert.deepEqual(saveEarlierRounds({ pr: 63, view }), [A, B]);
    const rebuilt = buildCar({ pr: 63, view, a: files });
    assert.equal(rebuilt.rounds[0].findings[0].verdict, 'real');
    assert.equal(postedData(rebuilt.body).totals.sonnet.real, 1);
  } finally {
    if (before === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const carSettingsIn = (root, repoRoot = PRODUCT) => () => loadSettings({ env: {}, root, localDir: null, repoRoot });

test('#1707 RT_CAR_REVIEWERS: the system default is Sonnet alone (#185), the product adds Kimi, a local line wins', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'car-reviewers-1707-'));
  try {
    const unset = carReviewers(carSettingsIn(dir, dir));
    assert.deepEqual(unset, { keys: ['sonnet'], level: 'system', error: null });
    const product = carReviewers(carSettingsIn(dir));
    assert.deepEqual([product.level, [...product.keys]], ['project', ['sonnet', 'gemini', 'deepseek_agentic', 'kimi_agentic']], "ACME's value: Kimi beside Gemini, Gemini stays");
    fs.writeFileSync(path.join(dir, 'rational-trains.env'), 'RT_CAR_REVIEWERS=kimi_agentic,sonnet\n');
    assert.deepEqual(carReviewers(carSettingsIn(dir)), { keys: ['sonnet', 'kimi_agentic'], level: 'local', error: null });
    for (const bad of ['sonnet,kimi', 'gemini,deepseek_agentic', 'sonnet,sonnet']) {
      fs.writeFileSync(path.join(dir, 'rational-trains.env'), `# a car's round 1\nRT_CAR_REVIEWERS=${bad}\n`);
      const refused = carReviewers(carSettingsIn(dir));
      assert.deepEqual(refused.keys, ['sonnet'], bad);
      assert.match(refused.error, /rational-trains\.env, line 2: .*\(RT_CAR_REVIEWERS\) is not a list of the reviewers' keys/, bad);
      assert.match(roundOneLine(refused), /`RT_CAR_REVIEWERS` could not be read \(.*\): Sonnet alone until it is fixed\.$/);
    }
    assert.equal(roundOneLine(product), "**Round 1's reviewers:** Sonnet, Gemini, DeepSeek agentic, Kimi, from `RT_CAR_REVIEWERS` (project level); a car's own **Reviewers:** line wins over it.");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#1707 Kimi is a column of its own, K1 rows, round 1 only and never gating', () => {
  const sonnet = { kind: 'claude-review', reviewer: 'sonnet', harness: 'agentic', model: 'claude-sonnet-5-5', head: HEAD, gate: 'PASS', kept: [{ severity: 'P2', title: 'a sonnet one', where: 'tools/x.mjs:40' }], dropped: [], stray: [], knownIssues: [], changedRead: 2, readable: 2, seconds: 120, costUsd: 0.4 };
  const kimi = { kind: 'claude-review', reviewer: 'kimi_agentic', harness: 'agentic', model: 'kimi-k3.1-pro', effort: 'high', head: HEAD, gate: 'FAIL (1 critical finding)', kept: [{ severity: 'P1', title: 'a kimi one', where: 'tools/x.mjs:44' }], dropped: [], stray: [], knownIssues: [], changedRead: 2, readable: 2, seconds: 300, costUsd: 0.21, billing: 'platform key' };
  assert.deepEqual(parseVerdict('K1=real:fixed'), ['K1', { verdict: 'real', note: 'fixed' }]);
  assert.deepEqual(parseVerdict('R1KK1=false')[0], 'R1KK1');
  assert.deepEqual(idParts('K1'), { reviewer: 'kimi_agentic', kind: 'kept' });
  const results = { sonnet, kimi_agentic: kimi };
  const rows = findingsOf(results);
  assert.deepEqual(rows.map((r) => [r.id, r.also]), [['S1', ['K1']], ['K1', ['S1']]]);
  applyVerdicts(rows, {}, [parseVerdict('S1=false:no'), parseVerdict('K1=real:fixed in abc1234')]);
  const from = { keys: ['sonnet', 'gemini', 'kimi_agentic'], level: 'local', error: null };
  const body = renderCar({ pr: 1707, head: HEAD, tests, ...results, rows, known: knownOf(results), version: null, due: ['gemini', 'kimi_agentic'], dueFrom: from, started: { gemini: false, kimi_agentic: true } });
  assert.match(body, /^\| \| Sonnet 5\.6 \| Gemini \| Kimi, agentic \(high\) \|$/m);
  assert.match(body, /^\| model \| ` claude-sonnet-5-5 ` \| – \| ` kimi-k3\.1-pro ` \|$/m);
  assert.match(body, /\| K1 = S1 \| Kimi \| P1 \|/);
  assert.match(body, /^\*\*Round 1's reviewers:\*\* Sonnet, Gemini, Kimi, from `RT_CAR_REVIEWERS` \(local level\)/m);
  assert.match(body, /Kimi has Sonnet's harness too, through Moonshot's Anthropic-format endpoint, in Gemini's shadow, and never blocks the merge \(on trial, #1707\)/);
  const data = postedData(body);
  assert.deepEqual([data.kimi_agentic.kept, data.kimi_agentic.real, data.kimi_agentic.costUsd], [1, 1, 0.21]);
  assert.deepEqual(reviewRunRows({ pr: 1707, rounds: [{ head: HEAD, ...data }] }).map((r) => [r.reviewer, r.billing, r.harness]), [['sonnet', 'subscription', 'agentic'], ['kimi_agentic', 'platform key', 'agentic']]);
  assert.equal(countsAsRound({ head: HEAD, kimi_agentic: { ran: true, gate: 'PASS' } }), false, 'a round Kimi alone reviewed takes no place');
  const r1 = { head: 'f'.repeat(40), sonnet: { ran: true, gate: 'PASS', kept: 1, real: 1, false: 0 }, kimi_agentic: { ran: true, gate: 'PASS', kept: 0, real: 0, false: 0 }, findings: [] };
  const second = renderCar({ pr: 1707, head: HEAD, tests, sonnet, rows: findingsOf({ sonnet }), version: null, earlier: [r1], due: ['gemini', 'kimi_agentic'], dueFrom: from, started: { gemini: false, kimi_agentic: false } });
  assert.match(second, /^\| gate \| ` PASS ` \| not run \(round 1 only\) \|$/m, 'Gemini, listed but never run, has no column after round 1 (#2096)');
  assert.doesNotMatch(second, /Round 1's reviewers/);
  const unread = renderCar({ pr: 1707, head: HEAD, tests, sonnet, rows: findingsOf({ sonnet }), version: null, due: [], dueFrom: { keys: ['sonnet'], level: null, error: 'x.env, line 2: refused' } });
  assert.match(unread, /^\*\*Round 1's reviewers:\*\* `RT_CAR_REVIEWERS` could not be read \(x\.env, line 2: refused\): Sonnet alone until it is fixed\.$/m);
  assert.match(second, /_Kimi reviews round 1 only \(#1707\)/);
});

test('#1729 carEstimate: the Size line of the issue the branch or the title names', () => {
  const asked = [];
  const read = (body) => (issue) => carSizeOf(issue, { gh: (args) => (asked.push(args.slice(0, 3).join(' ')), issueSaid(body)) });
  assert.deepEqual(carEstimate({ headRefName: 'feat/1729-size-estimate', title: 'x (#1)' }, { sizeOf: read('**Size:** about 75 code lines\n') }), { issue: 1729, size: { lines: 75 } });
  assert.deepEqual(carEstimate({ headRefName: 'size-estimate', title: 'feat: estimate (#1728)' }, { sizeOf: read('**Size:** large\n\nThe reason: one move.\n') }), { issue: 1728, size: { large: true, reason: 'one move.' } });
  assert.deepEqual(carEstimate({ headRefName: 'fix/1730-x' }, { sizeOf: read('No size here.\n') }), { issue: 1730, size: null });
  assert.deepEqual(carEstimate({ headRefName: 'fix/1730-x' }, { sizeOf: read('**Size:** about two hundred\n') }), { issue: 1730, size: null });
  assert.deepEqual(asked, ['issue view 1729', 'issue view 1728', 'issue view 1730', 'issue view 1730']);
  const failing = () => {
    throw new Error('GraphQL: Could not resolve to an issue\nmore');
  };
  assert.deepEqual(carEstimate({ headRefName: 'feat/1729-x' }, { sizeOf: failing }), { issue: 1729, error: 'GraphQL: Could not resolve to an issue' });
  assert.deepEqual(carEstimate({ headRefName: 'main', title: 'no car' }, { sizeOf: failing }), { issue: null });
});

test('ready for deployment is the tests passed and the reviews letting the car merge (#1732)', () => {
  const H = (c) => c.repeat(40);
  const round = (head, findings) => ({ head, sonnet: { ran: true, gate: 'PASS' }, findings });
  const real = (severity) => ({ id: 'S1', kind: 'kept', severity, verdict: 'real' });
  const cases = [[], [round(H('1'), [])], [round(H('1'), [real('P1')])], [round(H('1'), [real('P2')]), round(H('2'), [real('P2')])], [round(H('1'), [{ id: 'S1', verdict: 'pending' }])], [{ head: H('1'), gemini: { ran: true, gate: 'PASS' }, findings: [] }]];
  for (const rounds of cases) {
    for (const lastRound of [2, 3]) {
      for (const head of [H('1'), H('2'), H('3')]) {
        const reviews = reviewsLetMerge({ rounds, head, lastRound });
        assert.equal(readyToDeploy({ rounds, testsPassed: true, head, lastRound }), reviews, JSON.stringify({ rounds, head, lastRound }));
        assert.equal(readyToDeploy({ rounds, testsPassed: false, head, lastRound }), false);
      }
    }
  }
  assert.equal(readyToDeploy({ rounds: [round(H('1'), [])], head: H('1') }), false, 'no test result is not a pass');
});

test('a car PR into train/<v> takes the train version from its base', () => {
  assert.equal(trainVersionOf('train/0.5.41'), '0.5.41.0');
  assert.equal(trainVersionOf('train/0.5.36.1'), '0.5.36.1');
  for (const base of ['main', 'train/next', null, undefined]) assert.equal(trainVersionOf(base), null);
});

const SONNET_PASS = { kind: 'claude-review', reviewer: 'sonnet', head: HEAD, gate: 'PASS (no findings)', kept: [], dropped: [], stray: [], readable: 2, changedRead: 2, seconds: 60, costUsd: 0.5 };
const AGENTIC = (gate, o = {}) => ({ kind: 'claude-review', reviewer: 'deepseek_agentic', harness: 'agentic', head: HEAD, gate, kept: [], dropped: [], stray: [], readable: 2, changedRead: 0, seconds: 5, costUsd: 0, billing: 'platform key', ...o });
const reportOf = (deepseek_agentic) => {
  const results = { sonnet: SONNET_PASS, deepseek_agentic };
  return renderCar({ pr: 736, head: HEAD, tests, ...results, rows: findingsOf(results), known: knownOf(results), version: null, due: ['deepseek_agentic'] });
};

// protects: a 402 run read as "reviewed, found nothing" (0/0/0), and a review that found nothing losing its 0/0/0
test('#736: a DeepSeek run that failed with 402 is no round and says why; one that found nothing still reads 0 / 0 / 0', () => {
  const failed = AGENTIC('FAIL (exit 1, result: success (API 402), empty answer)');
  const body = reportOf(failed);
  assert.match(body, /^\| gate \| ` PASS \(no findings\) ` \| ✗ balance: ` FAIL \(exit 1, result: success \(API 402\), empty answer\) ` \|$/m);
  assert.match(body, /^\| findings kept \| 0 \| – \|$/m, 'a failed run counts nothing, never a 0');
  assert.match(body, /^\| cost \| \$0\.50 \(subscription\) \| \$0\.00 \(platform key\) \|$/m, 'its cost stays');
  const data = postedData(body);
  assert.equal(data.deepseek_agentic.failed, 'balance');
  const t = data.totals.deepseek_agentic;
  assert.deepEqual([t.ran, t.rounds, t.failed, t.why, t.costUsd], [false, 0, 1, 'balance', 0]);
  const [row] = reviewRunRows({ pr: 736, rounds: [{ head: HEAD, deepseek_agentic: data.deepseek_agentic }] });
  assert.deepEqual([row.round, row.gate, row.cost_usd], [1, failed.gate, '0.000'], 'the journal keeps its row: the views read its gate');
  const clean = postedData(reportOf(AGENTIC('PASS (no findings)', { changedRead: 2 })));
  assert.deepEqual([clean.deepseek_agentic.failed, clean.totals.deepseek_agentic.rounds, clean.totals.deepseek_agentic.kept], [null, 1, 0]);
  assert.match(renderTrain([data, clean]), /^\| cars reviewed \| 2 \| 1 \(✗ balance on 1\) \|$/m);
});

// protects: a train report counting a reviewer that failed on every car as one that reviewed them, or naming no reason
test('#736: the train report names a reviewer that reviewed no car and why, keeps its cost, and reads a report posted before', () => {
  const failed = postedData(reportOf(AGENTIC('FAIL (exit 1, result: success (API 429), 429 on every try (11), empty answer)', { costUsd: 0.01 })));
  const report = renderTrain([failed, { ...failed, pr: 737 }]);
  assert.match(report, /^\*\*Reviewed no car:\*\* DeepSeek agentic: ✗ quota on 2 of 2 cars\./m);
  assert.match(report, /^\| cars reviewed \| 2 \| 0 \(✗ quota on 2\) \|$/m);
  assert.match(report, /^\| findings kept \| 0 \| – \|$/m, 'its counts are dashes');
  assert.match(report, /^\| cost \| \$1\.00 .* \| \$0\.02 \(platform key\) \|$/m);
  const before = { ...failed, totals: { ...failed.totals, deepseek_agentic: { ran: true, rounds: 1, kept: 0, real: 0, false: 0, costUsd: 0 } }, deepseek_agentic: { ...failed.deepseek_agentic, gate: 'FAIL (exit 1, result: success (API 402), empty answer)', failed: undefined } };
  assert.match(renderTrain([before]), /DeepSeek agentic: ✗ balance on 1 of 1 cars/, 'a report from before #736 is read from its gate');
});

// protects: a posted report whose evidence was read before its rows were written, or read at all with the journal off
test('#1507 the posted body opens with `## Review` and `## Proof`, read after the rows were written; RT_QUALITY_OFF=1 reads none', async () => {
  const order = [];
  const body = renderCar({ pr: 77, head: HEAD, tests, sonnet: passed, rows: [] });
  const car = { body, rounds: [{ head: HEAD, sonnet: passed, findings: [{ id: 'S1', severity: 'P2', title: 't', where: 'a.mjs:1', model: 'Sonnet', verdict: 'real', note: 'fixed' }] }], lateRows: [] };
  const recordImpl = async (tables) => (order.push(`write ${Object.keys(tables).join(',')}`), { ok: true });
  const syncImpl = async () => (order.push('sync'), null);
  const read = async ({ pr, head }) => (order.push(`read ${pr} ${head.slice(0, 7)}`), { pr, head, review: { rows: [{ finding_id: 'S1', round: 1, reviewer: 'sonnet', severity: 'P2', title: 't', place: 'a.mjs:1', verdict: 'real', note: 'fixed' }] }, proof: { tests: { rows: [] }, e2e: { rows: [] }, proofs: { rows: [] } } });
  const evidenceImpl = (o) => carEvidence({ ...o, read });
  const on = await recordedBody(77, car, HEAD, { recordImpl, syncImpl, evidenceImpl, env: { RT_QUALITY_OFF: '0' } });
  assert.deepEqual([order.findIndex((o) => /^write .*findings/.test(o)) >= 0, order.slice(-2)], [true, ['sync', 'read 77 abc1234']]);
  const lines = on.body.split('\n');
  assert.deepEqual(lines.slice(0, 4), ['<!-- car-report -->', lines[1], '', '## Review']);
  assert.match(lines[1], /^### Car report: PR #77/);
  assert.match(on.body, /\| S1 \| 1 \| sonnet \| P2 \| t \| ` a\.mjs:1 ` \| real: fixed \|\n\n## Proof\n\nNo proof recorded for `abc1234`\.\n\n### The rounds\n/);
  assert.ok(on.body.endsWith(body.slice(body.indexOf('\n<!-- car-report-data '))), 'the hidden data stays last');
  order.length = 0;
  const off = await recordedBody(77, car, HEAD, { recordImpl, syncImpl, evidenceImpl, env: { RT_QUALITY_OFF: '1' } });
  assert.ok(!order.some((o) => o.startsWith('read')));
  assert.match(off.body, /^<!-- car-report -->\n### Car report: [^\n]*\n\n## Review\n\nNot read: RT_QUALITY_OFF=1 writes no row, so none is read\.\n\n## Proof\n\nNot read: RT_QUALITY_OFF=1/);
});
