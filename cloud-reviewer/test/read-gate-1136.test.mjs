import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildCar, findingsOf, ladderNumbers, noReviewNote, postedData, readyToDeploy, renderCar } from '../car-report.mjs';
import { countsOnLadder, reviewsHold, reviewsLetMerge } from '../lib/ladder.mjs';
import { crossText, decide, decideSaved, decideSavedFile, readGate, readShare, thinRead } from '../lib/read-gate.mjs';
import { modelStats } from '../lib/report-findings.mjs';
import { readFocus, reviewReading } from '../claude-pr.mjs';
import { refuseBeyondLadder } from '../lib/pr-checkout.mjs';
import { renderPrPosted } from '../lib/train-run.mjs';
import { reviewsRefusal } from '../../train/queue-reviews.mjs';
import { loadSettings, REGISTRY } from '../../lib/settings.mjs';
import { reviewsDir } from '../../lib/reviewers.mjs';

const GATE = Object.freeze({ minPercent: 50, minFiles: 8 });
const H1 = '1'.repeat(40);
const H2 = '2'.repeat(40);
const H3 = '3'.repeat(40);
const sonnetAt = (head, o = {}) => ({ kind: 'claude-review', model: 'claude-sonnet-5-5', effort: 'high', head, gate: 'PASS (no findings)', kept: [], dropped: [], stray: [], changedRead: 9, readable: 25, seconds: 60, costUsd: 0.2, ...o });
const saved = (head, sonnet, findings = []) => ({ head, sonnet: { ran: true, gate: 'PASS', kept: findings.length, real: 0, false: 0, design: 0, pending: 0, realCritical: 0, both: 0, ...sonnet }, findings });
const realP2 = { id: 'S1', model: 'Sonnet', kind: 'kept', severity: 'P2', title: 't', where: 'a.js:1', verdict: 'real', p2Kind: 'other', note: '', also: [] };
const row = (body, name) => body.split('\n').find((l) => l.startsWith(`| ${name} |`));

// protects: the share rule itself, its boundary, the file count, and an unmeasured count read as thin
test('#1136 thinRead: thin, not thin, under the file count, and an unmeasured count', () => {
  assert.deepEqual(thinRead({ changedRead: 9, changedFiles: 25 }, GATE), { read: 9, of: 25, percent: 36, minPercent: 50, minFiles: 8 });
  assert.equal(thinRead({ changedRead: 4, changedFiles: 8 }, GATE), null, 'exactly the share counts');
  assert.deepEqual(thinRead({ changedRead: 3, changedFiles: 8 }, GATE)?.percent, 37);
  assert.equal(thinRead({ changedRead: 1, changedFiles: 7 }, GATE), null, 'a car under the file count is as before');
  for (const counts of [{ changedRead: null, changedFiles: 25 }, { changedRead: 3, changedFiles: null }, {}]) assert.equal(thinRead(counts, GATE), null);
  assert.equal(readShare({ changedRead: 9, changedFiles: 25 }), ' (36%)');
  assert.equal(readShare({ changedRead: null, changedFiles: 25 }), '');
  assert.equal(readShare({ changedRead: 0, changedFiles: 0 }), '');
});

// protects: a thin gating round taking a place on the ladder, or letting the queue merge the car
test('#1136 a thin gating round does not count, holds the car and says why', () => {
  const thin = saved(H1, { changedRead: 9, changedFiles: 25, thinRead: thinRead({ changedRead: 9, changedFiles: 25 }, GATE) });
  assert.equal(countsOnLadder(thin), false);
  assert.equal(countsOnLadder(saved(H1, { changedRead: 3, changedFiles: 7, thinRead: null })), true, 'under the file count');
  assert.equal(countsOnLadder(saved(H1, { changedRead: null, changedFiles: null })), true, 'no count');
  assert.equal(reviewsLetMerge({ rounds: [thin], head: H1, lastRound: 2 }), false);
  assert.equal(reviewsHold({ rounds: [thin], head: H1, lastRound: 2 }), 'no counted round: its gating review read 9 of 25 changed files (36%), under 50% on a car of 8 or more files, so it is not the gating review (#1136)');
  assert.equal(readyToDeploy({ rounds: [thin], testsPassed: true, head: H1, lastRound: 2 }), false);
  assert.equal(noReviewNote(thin, 1), 'Sonnet read 9 of 25 changed files (36%), under RT_REVIEW_MIN_READ_PERCENT (50) on a car of 8 or more files: not the gating review until its one cross-check; run Sonnet again, once, its focus naming the unread files');
});

// protects: the decision lost from the saved round, or taken for a reviewer that never gates
test("#1136 decide: the gating review's stats only, and only with a gate", () => {
  const stats = (o) => modelStats(sonnetAt(H1, o), [], 'Sonnet');
  assert.deepEqual(decide(stats(), 'sonnet', GATE).thinRead, { read: 9, of: 25, percent: 36, minPercent: 50, minFiles: 8 });
  assert.equal(decide(stats({ changedRead: 20 }), 'sonnet', GATE).thinRead, null);
  assert.equal('thinRead' in decide(stats(), 'sonnet', null), false, 'no gate: a later report decides');
  assert.equal('thinRead' in decide(modelStats({ head: H1, gate: 'PASS', changedRead: 1, diffFiles: 25 }, [], 'Gemini'), 'gemini', GATE), false);
  assert.equal('thinRead' in decide(modelStats(null, [], 'Sonnet'), 'sonnet', GATE), false, 'no review, nothing decided');
  const crossed = decide(stats(), 'sonnet', GATE, { rerun: { gate: 'PASS' } });
  assert.deepEqual([crossed.thinRead, crossed.crossCheck], [null, { read: 9, of: 25, percent: 36, minPercent: 50, minFiles: 8 }], '#1544: its one re-run had, it counts');
  assert.deepEqual(decide(stats({ changedRead: 20 }), 'sonnet', GATE, { rerun: { gate: 'PASS', thin: { read: 4 } } }).crossCheck, { read: 20, of: 25, percent: 80, minPercent: 50, minFiles: 8, first: 4 });
  assert.equal('crossCheck' in decide(stats({ changedRead: 20 }), 'sonnet', GATE, { rerun: { gate: 'FAIL' } }), false, 'a #1108 re-run that read enough is no cross-check');
  assert.equal(readGate(GATE), GATE);
});

// protects: [1819-f735f2] a failed gating run read as a thin one, and the queue's refusal naming the wrong reason (#1527)
test('[1819-f735f2] a gating run that failed is never thin: the report shows it failing and the queue says the review failed', () => {
  const gate = 'FAIL (claude exited 1, no answer)';
  assert.equal(decide(modelStats(sonnetAt(H1, { gate, changedRead: 2 }), [], 'Sonnet'), 'sonnet', GATE).thinRead, null);
  const body = renderCar({ pr: 1527, head: H1, tests: null, sonnet: sonnetAt(H1, { gate, changedRead: 2 }), rows: [], version: null, gate: GATE });
  assert.doesNotMatch(body, /changed files \(8%\), under RT_REVIEW_MIN_READ_PERCENT/);
  assert.match(row(body, 'gate'), /✗ error: ` FAIL \(claude exited 1, no answer\) `/);

  const failed = () => [saved(H1, { gate, changedRead: 2, changedFiles: 25, thinRead: thinRead({ changedRead: 2, changedFiles: 25 }, GATE) })];
  const why = 'no counted round: the review failed (failing), so no gating review happened; run Sonnet again, once';
  assert.equal(reviewsHold({ rounds: failed(), head: H1, lastRound: 2 }), why, 'a thin decision saved before the rule is not read');
  const writes = [];
  assert.equal(reviewsRefusal({ pr: 1527, head: H1, file: '/r/rounds-1527.json', read: failed, lastRound: () => 2, gate: GATE, write: (f, t) => writes.push(JSON.parse(t)) })?.startsWith(`the reviews of PR #1527 do not let it merge: ${why}`), true);
  assert.deepEqual(writes.map((r) => r[0].sonnet.thinRead), [null], 'and it is taken back where it is saved');
  const unsaved = [saved(H1, { gate, changedRead: 2, changedFiles: 25 })];
  assert.equal(decideSaved(unsaved, GATE), false);
  assert.equal('thinRead' in unsaved[0].sonnet, false, 'a failed run measured before the rule takes no thin decision');
});

// protects: the report hiding why the round took no place, or the share the row adds
test('#1136 the report: the line under the table, the percent in the row, no round number', () => {
  const sonnet = sonnetAt(H2);
  const body = renderCar({ pr: 1136, head: H2, tests: null, sonnet, rows: findingsOf({ sonnet }), version: null, gate: GATE });
  assert.match(body, /^_At `2222222`: Sonnet read 9 of 25 changed files \(36%\), under RT_REVIEW_MIN_READ_PERCENT \(50\) on a car of 8 or more files: not the gating review until its one cross-check; run Sonnet again, once, its focus naming the unread files\._$/m);
  assert.equal(row(body, 'changed files read'), '| changed files read | 9/25 (36%) |');
  assert.doesNotMatch(body, /· round 1 \/ 3/);
  assert.deepEqual(postedData(body).sonnet.thinRead, { read: 9, of: 25, percent: 36, minPercent: 50, minFiles: 8 });
  const again = renderCar({ pr: 1136, head: H2, tests: null, sonnet: sonnetAt(H2, { rerun: { gate: 'PASS', costUsd: 0.1, seconds: 9 } }), rows: [], version: null, gate: GATE });
  assert.match(again, /^_At `2222222`: Sonnet read 9 of 25 changed files \(36%\) across the run and its cross-check, RT_REVIEW_MIN_READ_PERCENT 50: the round counts, and it is never run a third time \(#1544\)\._$/m);
  assert.match(again, /· round 1 \/ 3/);
  assert.match(renderCar({ pr: 1136, head: H2, tests: null, sonnet: sonnetAt(H2, { changedRead: 13 }), rows: [], version: null, gate: GATE }), /· round 1 \/ 3/);
});

// protects: a round saved before #1136 escaping the rule, or a recorded decision overwritten by today's thresholds
test('#1136 a saved round measured before the rule takes its decision once, then the ladder and the queue read it', () => {
  const rounds = () => [saved(H1, { changedRead: 3, changedFiles: 10 }), saved(H2, { changedRead: 9, changedFiles: 10 }, [realP2])];
  const before = rounds();
  assert.deepEqual(ladderNumbers(before), [1, 2]);
  assert.equal(reviewsHold({ rounds: before, head: H2, lastRound: 2 }), null, 'before: a P2 in the last round merges');
  const writes = [];
  assert.equal(reviewsRefusal({ pr: 1136, head: H2, file: '/r/rounds-1136.json', read: rounds, lastRound: () => 2, gate: GATE, write: (f, t) => writes.push([f, JSON.parse(t)]) }), 'the reviews of PR #1136 do not let it merge: round 1 has a verified real blocking finding: R2S1; its fix is reviewed in round 2. Have the findings, and a last round\'s P1 fixes at this head, verified by a session that did not write the car (verify-findings.mjs --pr 1136 --post, #1574, #1575) or review the fix by the ladder, post the car report again (car-report.mjs --pr 1136 --post), then run the queue again');
  assert.equal(writes.length, 1);
  assert.equal(writes[0][0], '/r/rounds-1136.json');
  assert.deepEqual(writes[0][1].map((r) => r.sonnet.thinRead?.percent ?? null), [30, null]);
  const after = rounds();
  assert.equal(decideSaved(after, GATE), true);
  assert.deepEqual(ladderNumbers(after), [null, 1]);
  assert.equal(decideSaved(after, GATE), false, 'decided once');
  const kept = [saved(H1, { changedRead: 3, changedFiles: 10, thinRead: null }), saved(H2, { changedRead: null, changedFiles: null })];
  assert.equal(decideSaved(kept, GATE), false);
  assert.equal(decideSaved(kept, GATE, true), true, "the caller's change is kept");
  assert.equal(kept[0].sonnet.thinRead, null);
  assert.equal('thinRead' in kept[1].sonnet, false, 'an unmeasured round is left as it is');
  const none = [];
  decideSavedFile(rounds(), '/r/x.json', { minPercent: 20, minFiles: 8 }, () => none.push(1));
  assert.equal(none.length, 1, 'decided, so written, even when nothing is thin');
});

// protects: a review start refused on a ladder place a thin saved round no longer holds
test('#1136 the review start reads the saved rounds with their decision, and writes it back', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'read-gate-1136-'));
  try {
    const file = path.join(dir, 'rounds-1136.json');
    fs.writeFileSync(file, JSON.stringify([saved(H1, { changedRead: 2, changedFiles: 12 }), saved(H2, { changedRead: 12, changedFiles: 12 })]));
    await assert.doesNotReject(refuseBeyondLadder(1136, H3, dir, 2));
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).map((r) => r.sonnet.thinRead?.read ?? null), [2, null]);
    fs.writeFileSync(file, JSON.stringify([saved(H1, { changedRead: 12, changedFiles: 12 }), saved(H2, { changedRead: 12, changedFiles: 12 })]));
    await assert.rejects(refuseBeyondLadder(1136, H3, dir, 2), /there is no round 3/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: the car report's own rebuild of saved rounds placing a thin one on the ladder
test('#1136 buildCar decides a saved round and keeps the decision with the rounds', () => {
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'read-gate-1136-car-'));
  const was = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = cache;
  try {
    const dir = reviewsDir();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'rounds-1136.json'), JSON.stringify([saved(H1, { changedRead: 2, changedFiles: 12 })]));
    const file = path.join(cache, 'sonnet.json');
    fs.writeFileSync(file, JSON.stringify(sonnetAt(H2, { changedRead: 12, readable: 12 })));
    const view = { headRefName: 'feat/1136-review-read-gate', headRefOid: H2, title: 'feat: x (#1136)', commits: [{ oid: H1 }, { oid: H2 }] };
    const car = buildCar({ pr: 1136, view, a: { sonnet: file }, version: null });
    assert.equal(car.changed, true);
    assert.equal(car.rounds[0].sonnet.thinRead.read, 2);
    assert.equal(car.rounds[1].sonnet.thinRead, null);
    assert.deepEqual(ladderNumbers(car.rounds), [null, 1]);
    assert.match(car.body, /· round 1 \/ 3 ·/);
    assert.match(car.body, /^_At `1111111`: Sonnet read 2 of 12 changed files \(16%\)/m);
  } finally {
    if (was === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = was;
    fs.rmSync(cache, { recursive: true, force: true });
  }
});

const ran = (o = {}) => ({ gate: 'PASS (no findings)', readable: 10, changedRead: 3, changedFiles: Array.from({ length: 10 }, (_, i) => `f${i}.js`), unread: Array.from({ length: 7 }, (_, i) => `f${i + 3}.js`), costUsd: 0.4, seconds: 30, ...o });
const standIn = (...answers) => {
  const focuses = [];
  return { focuses, review: async (focus) => (focuses.push(focus), answers[focuses.length - 1]) };
};

// protects: a thin Sonnet round recorded without its one re-run, or re-run without end
test('#1136 a thin Sonnet read runs once more, its focus naming the unread files, and never a third time', async () => {
  const said = [];
  const twice = standIn(ran(), ran({ changedRead: 4, unread: ['f0.js', 'f1.js', 'f2.js', 'f7.js', 'f8.js', 'f9.js'] }));
  const r = await reviewReading(twice.review, { reviewer: 'sonnet', focus: 'money', gate: GATE, say: (l) => said.push(l) });
  assert.deepEqual(twice.focuses, ['money', readFocus(ran().unread, 'money')]);
  assert.deepEqual([r.changedRead, r.unread], [7, ['f7.js', 'f8.js', 'f9.js']], '#1544: the files either try read');
  assert.equal(r.costUsd, 0.8);
  assert.deepEqual(r.rerun, { gate: 'PASS (no findings)', costUsd: 0.4, seconds: 30, thin: { read: 3, of: 10, percent: 30, minPercent: 50, minFiles: 8 } });
  assert.match(said[0], /read 3 of 10 changed files \(30%\), under RT_REVIEW_MIN_READ_PERCENT \(50\): run once more with --focus naming the unread \(7\) \(#1136\)/);
  const stats = decide(modelStats({ ...sonnetAt(H1), changedRead: r.changedRead, readable: r.readable }, [], 'Sonnet'), 'sonnet', GATE, r);
  assert.equal(stats.thinRead, null);
  assert.match(crossText('Sonnet', stats.crossCheck), /^Sonnet read 7 of 10 changed files \(70%\) across the run and its cross-check \(the run alone 3\), RT_REVIEW_MIN_READ_PERCENT 50: the round counts/);
  for (const [reviewer, first, gate] of [['sonnet', ran({ changedRead: 5 }), GATE], ['sonnet', ran(), null], ['deepseek', ran(), GATE], ['sonnet', ran({ gate: 'FAIL (exit 1, empty answer)' }), GATE], ['sonnet', ran({ readable: 7, unread: ['f6.js'] }), GATE]]) {
    const once = standIn(first);
    assert.equal(await reviewReading(once.review, { reviewer, gate, say() {} }), first);
    assert.equal(once.focuses.length, 1, `${reviewer} ${first.gate}`);
  }
  const p1 = { severity: 'P1', title: 'a real one', where: 'f0.js:1' };
  const p2 = { severity: 'P2', title: 'found twice', where: 'f1.js:2' };
  const kept = await reviewReading(standIn(ran({ kept: [p1, p2], dropped: [], stray: ['x'] }), ran({ changedRead: 6, kept: [p2], dropped: [], stray: [] })).review, { reviewer: 'sonnet', gate: GATE, say() {} });
  assert.deepEqual([kept.kept, kept.stray, kept.changedRead], [[p2, p1], ['x'], 3], "the first run's findings are kept, each once");
  const lost = await reviewReading(standIn(ran({ kept: [p1] }), ran({ gate: 'FAIL (exit 1, result: error (API 429), empty answer)', changedRead: 0, kept: [] })).review, { reviewer: 'sonnet', gate: GATE, say() {} });
  assert.deepEqual([lost.gate, lost.kept, lost.costUsd, Boolean(lost.rerun.thin)], ['PASS (no findings)', [p1], 0.8, true], 'a re-run that did not review leaves the first one standing');
  const none = standIn(ran({ gate: 'FAIL (read none of the 10 changed files)', changedRead: 0 }), ran({ changedRead: 2 }));
  const n = await reviewReading(none.review, { reviewer: 'sonnet', gate: GATE, say() {} });
  assert.equal(none.focuses.length, 2, 'a read-nothing re-run is the one re-run, even when the second is thin');
  assert.equal('thin' in n.rerun, false);
});

const used = (calls, turns, input, output) => ({ calls, turns, usage: { input, cached: 0, cacheWrite: 0, output }, attempts: { status: null, tries: [200], complete: false } });

// protects: a re-run's result.json pricing both tries while its calls, turns and tokens are the second's alone, so the inbox row disagrees with itself
test("[1828-0aad75] after a re-run the cost, calls, turns and tokens all cover both tries", async () => {
  const both = { input: 6000, cached: 0, cacheWrite: 0, output: 1100 };
  for (const first of [ran({ ev: used(4, 3, 1000, 200) }), ran({ gate: 'FAIL (read none of the 10 changed files)', changedRead: 0, ev: used(4, 3, 1000, 200) })]) {
    const r = await reviewReading(standIn(first, ran({ changedRead: 6, ev: used(10, 8, 5000, 900) })).review, { reviewer: 'sonnet', gate: GATE, say() {} });
    assert.deepEqual([r.costUsd, r.ev.calls, r.ev.turns, r.ev.usage, r.usage, r.ev.attempts.tries], [0.8, 14, 11, both, both, [200]], first.gate);
  }
  const unknown = await reviewReading(standIn(ran({ ev: { calls: 2, turns: null, usage: null } }), ran({ changedRead: 6, ev: used(10, 8, 5000, 900) })).review, { reviewer: 'sonnet', gate: GATE, say() {} });
  assert.deepEqual([unknown.ev.calls, unknown.ev.turns, unknown.usage], [12, null, null], "a try's count it did not report leaves the sum unknown, never the other's alone");
});

// protects: a thin first run's known-issue lines and token counts dropped by its cross-check, while its cost is still added
test("[1828-4fa7ef] a thin re-run keeps the first run's known-issue lines beside its own, each once, and adds both runs' counts", async () => {
  const first = ran({ knownIssues: ['a.js:1 the label wraps', 'b.js:2 a line both runs list'], ev: used(4, 3, 1000, 200) });
  const r = await reviewReading(standIn(first, ran({ changedRead: 6, knownIssues: ['b.js:2 a line both runs list', 'c.js:3 a new one'], ev: used(10, 8, 5000, 900) })).review, { reviewer: 'sonnet', gate: GATE, say() {} });
  assert.deepEqual(r.knownIssues, ['b.js:2 a line both runs list', 'c.js:3 a new one', 'a.js:1 the label wraps']);
  assert.deepEqual([r.costUsd, r.ev.calls, r.ev.turns, r.usage.input, r.usage.output], [0.8, 14, 11, 6000, 1100]);
  const failed = ran({ gate: 'FAIL (exit 1, result: error (API 429), empty answer)', changedRead: 0, knownIssues: [], ev: used(1, 1, 300, 0) });
  const stood = await reviewReading(standIn(first, failed).review, { reviewer: 'sonnet', gate: GATE, say() {} });
  assert.deepEqual([stood.gate, stood.knownIssues, stood.ev.calls, stood.usage.input], ['PASS (no findings)', first.knownIssues, 5, 1300], 'a re-run that did not review leaves the first standing, its lines with it');
});

// protects: the files-read share of a reviewer dropped from the car report or the close-out
test("#1136 every reviewer's files-read share is reported: four per car, two at the close-out", () => {
  const sonnet = sonnetAt(H2, { changedRead: 8, readable: 12 });
  const gemini = { head: H2, gate: 'PASS', kept: [], dropped: [], stray: [], changedRead: 6, diffFiles: 12, seconds: 300, costUsd: 0.9 };
  const agentic = (model) => ({ kind: 'claude-review', harness: 'agentic', model, head: H2, gate: 'PASS (no findings)', kept: [], dropped: [], stray: [], changedRead: 11, readable: 12, seconds: 90, costUsd: 0.3 });
  const deepseek_agentic = agentic('deepseek-v4-pro');
  const kimi_agentic = { ...agentic('kimi-k3.1-pro'), changedRead: 5 };
  const body = renderCar({ pr: 1136, head: H2, tests: null, sonnet, gemini, deepseek_agentic, kimi_agentic, rows: findingsOf({ sonnet, gemini, deepseek_agentic, kimi_agentic }), version: null, gate: GATE });
  assert.equal(row(body, 'changed files read'), '| changed files read | 8/12 (66%) | 6/12 (50%) | 11/12 (91%) | 5/12 (41%) |');
  assert.doesNotMatch(body, /^_At /m, 'only the gating review is held to the share');
  for (const [reviewer, read] of [['codex', 66], ['claude', 61]]) {
    assert.match(renderPrPosted({ reviewer, pr: 1136, title: 't', gate: 'PASS', kept: [], dropped: [], changedRead: read, readable: 67 }), new RegExp(`0 kept · 0 dropped by the quote gate · ${read}/67 changed files read`));
  }
});

// protects: the settings missing from the registry or their defaults moved from the owner's 30% from 8 files
test('#1544 the two settings: registered for every level a deployment sets, the defaults 30 and 8', () => {
  const s = loadSettings({ env: {}, root: null, localDir: null, probes: { metadata: () => null, gcloud: () => null, gitRemote: () => null } });
  for (const [variable, value] of [['RT_REVIEW_MIN_READ_PERCENT', '30'], ['RT_REVIEW_READ_GATE_FILES', '8']]) {
    const entry = REGISTRY.find((e) => e.variable === variable);
    assert.deepEqual([...entry.levels], ['local', 'project', 'system']);
    assert.ok(entry.readers.includes('rational-trains/cloud-reviewer/car-report.mjs') && entry.readers.includes('rational-trains/cloud-reviewer/claude-pr.mjs'), variable);
    assert.deepEqual([s.resolve(variable)?.level, s.resolve(variable)?.value], ['system', value]);
    assert.equal(entry.valid('0'), false);
  }
  assert.equal(REGISTRY.find((e) => e.variable === 'RT_REVIEW_MIN_READ_PERCENT').valid('101'), false);
  assert.deepEqual(Object.keys(readGate()), ['minPercent', 'minFiles']);
});

const old = (read, again) => ({ changedRead: read, changedFiles: 12, thinRead: { read, of: 12, percent: Math.floor((100 * read) / 12), minPercent: 50, minFiles: 8, ...(again ? { again: true } : {}) } });

// protects: a round #1136 decided thin still holding the car after its cross-check, or at today's share
test('#1544 saved #1136 decisions are migrated before the queue, the review start and the report place them', async () => {
  const writes = [];
  const queue = (rounds) => reviewsRefusal({ pr: 1544, head: H2, file: '/r/rounds-1544.json', read: () => rounds, lastRound: () => 2, write: (f, t) => writes.push(JSON.parse(t)) });
  assert.equal(queue([saved(H1, old(2, true)), saved(H2, old(4, false))]), null);
  assert.deepEqual(writes[0].map((r) => [r.sonnet.thinRead, r.sonnet.crossCheck?.read ?? null, r.sonnet.changedRead]), [[null, 2, 2], [null, null, 4]]);
  assert.deepEqual(ladderNumbers(writes[0]), [1, 2]);
  assert.match(queue([saved(H1, old(2, false))]), /no counted round: its gating review read 2 of 12 changed files \(16%\)/);
  assert.equal(writes.length, 1, 'a thin round with no cross-check stays as it was');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'read-gate-1544-'));
  try {
    const file = path.join(dir, 'rounds-1544.json');
    fs.writeFileSync(file, JSON.stringify([saved(H1, old(2, true)), saved(H2, old(4, false))]));
    await assert.rejects(refuseBeyondLadder(1544, H3, dir, 2), /there is no round 3/);
    assert.deepEqual(ladderNumbers(JSON.parse(fs.readFileSync(file, 'utf8'))), [1, 2]);
    fs.writeFileSync(file, JSON.stringify([saved(H1, old(2, false)), saved(H2, old(4, false))]));
    await assert.doesNotReject(refuseBeyondLadder(1544, H3, dir, 2));
    assert.deepEqual(ladderNumbers(JSON.parse(fs.readFileSync(file, 'utf8'))), [null, 1]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: the car report placing a cross-checked saved round off the ladder, or dropping its share line
test('#1544 buildCar counts a saved round with its cross-check had, and says both tries read it', () => {
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'read-gate-1544-car-'));
  const was = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = cache;
  try {
    const dir = reviewsDir();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'rounds-1544.json'), JSON.stringify([saved(H1, old(2, true)), saved(H2, old(2, false))]));
    const file = path.join(cache, 'sonnet.json');
    fs.writeFileSync(file, JSON.stringify(sonnetAt(H3, { changedRead: 12, readable: 12 })));
    const view = { headRefName: 'feat/1544-read-gate-cross-check', headRefOid: H3, title: 'feat: x (#1544)', commits: [{ oid: H1 }, { oid: H2 }, { oid: H3 }] };
    const car = buildCar({ pr: 1544, view, a: { sonnet: file }, version: null });
    assert.deepEqual(ladderNumbers(car.rounds), [1, null, 2]);
    assert.match(car.body, /· round 2 \/ 3 ·/);
    assert.match(car.body, /^_At `1111111`: Sonnet read 2 of 12 changed files \(16%\) across the run and its cross-check, RT_REVIEW_MIN_READ_PERCENT 50: the round counts/m);
    assert.match(car.body, /^_At `2222222`: Sonnet read 2 of 12 changed files \(16%\), under RT_REVIEW_MIN_READ_PERCENT \(50\)/m);
  } finally {
    if (was === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = was;
    fs.rmSync(cache, { recursive: true, force: true });
  }
});

// protects: a Codex review standing in for Sonnet's, or a thin Codex read holding a car Sonnet read enough of (#1567)
test("#1567 the read gate is Sonnet's alone, live and saved, and Codex never gives a round its place", () => {
  const codexAt = (o = {}) => modelStats({ head: H1, gate: 'PASS (no findings)', kept: [], dropped: [], changedRead: 1, readable: 25, ...o }, [], 'Codex');
  assert.equal('thinRead' in decide(codexAt(), 'codex', GATE), false, 'a thin Codex read is report-only');
  assert.equal(decideSaved([{ head: H1, codex: codexAt() }], GATE), false, 'a saved Codex read takes no decision');
  assert.equal(countsOnLadder({ head: H1, codex: codexAt({ changedRead: 25 }) }), false, 'a Codex review alone takes no place');
  assert.match(String(reviewsHold({ rounds: [{ head: H1, codex: codexAt({ changedRead: 25 }), findings: [] }], head: H1 })), /no gating review \(Sonnet's\)/);
  const both = { head: H1, sonnet: saved(H1, { changedRead: 20, changedFiles: 25 }).sonnet, codex: codexAt(), findings: [] };
  assert.equal(countsOnLadder(both), true, "Sonnet's own review counts, whatever Codex read");
  assert.equal(reviewsLetMerge({ rounds: [both], head: H1 }), true);
  const limited = codexAt({ gate: 'FAIL (Codex: plan limit reached, not run)', changedRead: 0 });
  assert.equal(limited.failed, 'error', 'its kind stays one the status snapshot names');
  assert.equal(noReviewNote({ head: H1, codex: limited }, 1),'no review happened on this commit: run Sonnet again, once (the same round)', 'a plan limit is no reason to run Codex again');
});
