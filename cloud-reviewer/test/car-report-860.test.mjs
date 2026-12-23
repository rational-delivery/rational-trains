import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildCar, cellCode, countsAsRound, findingsOf, headingOf, knownOf, ladderNumbers, lateFor, pendingEarlier, readyToDeploy, renderCar, renderTrain, REVIEWERS } from '../car-report.mjs';
import { knownIssueLines, knownIssuesOf, reviewHappened, saysNone, sideNotesOf, startRefusal } from '../lib/ladder.mjs';
import { keepPerHead, refuseBeyondLadder } from '../lib/pr-checkout.mjs';
import { appendItems, fileItems, itemLine, kindOfId, kindText, NOTE_MAX } from '../known-issue.mjs';
import { inputTokens, reviewRunRows } from '../../quality/reviews.mjs';
import { roundsByRule } from '../../quality/summary.mjs';
import { OLD_CACHES } from '../../lib/files.mjs';

const H1 = '1'.repeat(40);
const H2 = '2'.repeat(40);
const H3 = '3'.repeat(40);
const H4 = '4'.repeat(40);
const tests = { commit: H2.slice(0, 7), run: '2026_x_2222222_ff', verdict: 'PASSED', tests: { passed: 1, total: 1 }, files: { failed: 0, total: 1 }, lint: { errors: 0, warnings: 0 }, seconds: 10, wallSeconds: 20, costUsd: 0.1 };
const sonnetAt = (head, extra = {}) => ({ kind: 'claude-review', model: 'claude-sonnet-5-5', effort: 'high', head, gate: 'PASS (no findings)', kept: [], dropped: [], stray: [], knownIssues: [], changedRead: 1, readable: 1, seconds: 60, costUsd: 0.2, ...extra });
const geminiAt = (head, extra = {}) => ({ kind: 'gemini-review', head, gate: 'PASS', kept: [{ severity: 'P2', title: 'a gemini one', where: 'b.js:2' }], dropped: [], stray: [], changedRead: 1, diffFiles: 1, seconds: 300, costUsd: 0.9, ...extra });
const ran = (extra = {}) => ({ ran: true, gate: 'PASS', kept: 0, real: 0, false: 0, design: 0, pending: 0, realCritical: 0, both: 0, seconds: 60, costUsd: 0.2, ...extra });

function withCache(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'car-report-860-'));
  const before = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = dir;
  const reviews = path.join(dir, OLD_CACHES.reviews);
  fs.mkdirSync(reviews, { recursive: true });
  try {
    return fn(reviews, dir);
  } finally {
    if (before === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const put = (file, value) => fs.writeFileSync(file, JSON.stringify(value));

test("Gemini's tokens_input includes its cached tokens, as every other reviewer's does", () => {
  // Gemini's result: `input` is the uncached part (lib/stream.mjs, lib/direct.mjs tokensOf).
  assert.equal(inputTokens('gemini', { input: 20_000, cached: 80_000, output: 5_000 }), 100_000);
  assert.equal(inputTokens('gemini_toolless', { input: 1_000, cached: 0, output: 9 }), 1_000);
  // Sonnet's and Codex's `input` already counts the cache in: unchanged.
  assert.equal(inputTokens('sonnet', { input: 52_010, cached: 50_000, output: 3_000 }), 52_010);
  assert.equal(inputTokens('codex', { input: 1_000, cached: 400, output: 50 }), 1_000);
  assert.equal(inputTokens('deepseek', { cached: 100_000, cacheMiss: 25_000, output: 1 }), 125_000);
  assert.equal(inputTokens('gemini', null), null);
  assert.equal(inputTokens('gemini', { output: 3 }), null);
  const round = { head: H1, sonnet: ran({ tokens: { input: 52_010, cached: 50_000, output: 3_000 } }), gemini: ran({ tokens: { input: 20_000, cached: 80_000, output: 5_000 } }) };
  const rows = reviewRunRows({ pr: 860, rounds: [round] });
  assert.deepEqual(rows.map((r) => [r.reviewer, r.tokens_input, r.tokens_cached]), [['sonnet', 52_010, 50_000], ['gemini', 100_000, 80_000]]);
});

test("the heading names the effort the run recorded, not a hard-coded one", () => {
  const sonnetR = REVIEWERS.find((r) => r.key === 'sonnet');
  assert.equal(headingOf(sonnetR, ['xhigh']), 'Sonnet 5.6 (xhigh)');
  assert.equal(headingOf(sonnetR, ['high', 'xhigh', 'high']), 'Sonnet 5.6 (high, xhigh)');
  assert.equal(headingOf(sonnetR, []), 'Sonnet 5.6');
  assert.equal(headingOf(sonnetR, ['x) | injected']), 'Sonnet 5.6', 'only a plain word is shown');
  assert.equal(headingOf(REVIEWERS.find((r) => r.key === 'gemini'), ['high']), 'Gemini');
  const sonnet = sonnetAt(H2, { effort: 'xhigh' });
  const body = renderCar({ pr: 860, head: H2, tests, sonnet, rows: findingsOf({ sonnet }), version: null });
  assert.match(body, /^\| \| Sonnet 5\.6 \(xhigh\) \|$/m);
  assert.doesNotMatch(body, /\(high\)/);
  const train = renderTrain([{ pr: 1, sonnet: { ...ran(), effort: 'xhigh' }, totals: { sonnet: ran() } }, { pr: 2, sonnet: { ...ran(), effort: 'high' }, totals: { sonnet: ran() } }]);
  assert.match(train, /^\| \| Sonnet 5\.6 \(xhigh, high\) \|/m);
});

test('the ladder is read before a reviewer starts: no round 4 runs', async () => {
  const three = [H1, H2, H3].map((head) => ({ head, sonnet: ran() }));
  assert.match(startRefusal({ pr: 9, head: H4, rounds: three }), /there is no round 4 .* 4444444 would be one: 3 rounds .*Nothing was started/);
  assert.equal(startRefusal({ pr: 9, head: H3, rounds: three }), null);
  assert.equal(startRefusal({ pr: 9, head: H4, rounds: [three[0], { head: H2, sonnet: ran({ gate: 'FAIL (exit 1)' }), gemini: ran() }, three[2]] }), null);
  assert.equal(startRefusal({ pr: 9, head: H4, rounds: null }), null);
  const reviews = fs.mkdtempSync(path.join(os.tmpdir(), 'car-report-860-'));
  await assert.doesNotReject(refuseBeyondLadder(9, H4, reviews));
  put(path.join(reviews, 'rounds-9.json'), three);
  await assert.rejects(refuseBeyondLadder(9, H4, reviews), (e) => e.message.includes(path.join(reviews, 'rounds-9.json')));
  await assert.doesNotReject(refuseBeyondLadder(9, H3, reviews));
  fs.rmSync(reviews, { recursive: true, force: true });
  const read = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  assert.match(read('lib/pr-checkout.mjs'), /refuseBeyondLadder\(pr, view\.headRefOid, reviewsDir\(\), lastRoundOf\(pr\)\);/);
  assert.match(read('cloud-run.mjs'), /refuseBeyondLadder\(pr, view\.headRefOid, reviewsDir\(\), lastRoundOf\(pr\)\);/);
});

test('a Gemini start marker older than the job runs no longer counts as running', () => {
  withCache((reviews) => {
    const view = { headRefName: 'fix/860-x', headRefOid: H2, title: 'x (#860)', commits: [{ oid: H2 }] };
    const marker = (started) => put(path.join(reviews, 'gemini-860.start.json'), { execution: 'gemini-reviewer-x', head: H2, started });
    marker('2026-10-16T10:00:00.000Z');
    assert.equal(buildCar({ pr: 860, view, at: '2026-10-16T10:20:00.000Z' }).geminiRunning, true);
    assert.equal(buildCar({ pr: 860, view, at: '2026-10-16T10:36:00.000Z' }).geminiRunning, false, '30 minutes and five more are over');
    const car = buildCar({ pr: 860, view, at: '2026-10-16T12:00:00.000Z', car: { keys: ['sonnet', 'gemini'], level: 'system', error: null, due: ['gemini'] } });
    assert.match(car.body, /\| gate \| did not run \| started, no result collected \|/);
  });
  const read = fs.readFileSync(new URL('../car-report.mjs', import.meta.url), 'utf8');
  assert.match(read, /by its start marker \$\{path\.join\(car\.files\.dir, `gemini-\$\{pr\}\.start\.json`\)\}/, 'the refusal names the marker');
});

test('one item named twice in one call is filed once', () => {
  const line = (key) => `- [ ] **${key}** · round 1 / 3 · a "Known issues" line · x`;
  assert.deepEqual(appendItems('## Items\n', [line('PR #1 · Sonnet SK1 at aaa'), line('PR #1 · Sonnet SK1 at aaa')]).added.length, 1);
  withCache((reviews) => {
    put(path.join(reviews, 'rounds-860.json'), [{ head: H1, sonnet: ran(), findings: [], known: [{ id: 'SK1', model: 'Sonnet', kind: 'known', severity: 'P3', title: 'a caption wraps', where: 'b.js:7', verdict: 'real', note: 'read' }] }]);
    const r = fileItems({ train: 884, pr: 860, ids: ['SK1', 'R1SK1'], dryRun: true, dir: reviews });
    assert.equal(r.added.length, 1);
  });
});

test("the filed line: the whole note, the item's kind, and no '– (no review)'", () => {
  const note = `${'n'.repeat(400)} END`;
  const item = { model: 'Sonnet', bare: 'SK1', head: H1, kind: 'known', severity: 'P3', where: 'a.js:1', title: 't', note, round: null };
  const line = itemLine(860, item);
  assert.ok(line.includes(' END'), 'the note is not cut at 200 characters');
  assert.ok(NOTE_MAX >= 1000);
  assert.match(line, /· no round \(a commit with no gating review\) ·/);
  assert.doesNotMatch(line, /– \(no review\)/);
  assert.equal(kindText({ kind: 'stray', severity: 'P1' }), 'a P1 tag outside a finding');
  assert.equal(kindText({ kind: 'dropped', severity: 'P1' }), 'a P1 claim the quote gate could not check');
  assert.equal(kindText({ kind: 'kept', severity: 'P2' }), 'a kept P2 finding');
  assert.deepEqual(['G1', 'GD1', 'GS1', 'GK1', 'SK12'].map(kindOfId), ['kept', 'dropped', 'stray', 'known', 'known']);
  assert.equal(lateFor(null, H1), 'for `1111111`, a commit that took no round (no gating review happened on it)');
  assert.equal(lateFor(2, H1), 'for round 2 / 3 at `1111111`');
});

test("a bare id for a late review's finding reaches the row the report shows", () => {
  withCache((reviews) => {
    const view = { headRefName: 'fix/860-x', headRefOid: H2, title: 'x (#860)', commits: [{ oid: H1 }, { oid: H2 }] };
    put(path.join(reviews, 'rounds-860.json'), [{ head: H1, recordedAt: '2026-10-16T00:00:00.000Z', sonnet: ran(), findings: [], known: [] }]);
    fs.mkdirSync(path.join(reviews, 'sonnet-860', 'pr-860'), { recursive: true });
    put(path.join(reviews, 'sonnet-860', 'pr-860', 'result.json'), sonnetAt(H2));
    put(path.join(reviews, 'gemini-860.json'), geminiAt(H1));
    put(path.join(reviews, `gemini-860-${H1}.json`), geminiAt(H1));
    const car = buildCar({ pr: 860, view, a: { verdict: ['G1=real:read b.js:2'] } });
    assert.equal(car.store.R1G1?.verdict, 'real');
    assert.equal(car.lateRows.find((r) => r.id === 'R1G1').verdict, 'real');
    assert.match(car.body, /\| R1G1 \| P2 \| ` a gemini one ` \| ` b\.js:2 ` \| real: read b\.js:2 \|/);
    fs.rmSync(path.join(reviews, `gemini-860-${H1}.json`));
    assert.throws(() => buildCar({ pr: 860, view, a: { verdict: ['G1=real:x'] } }), /G1 is Gemini's, of its review of 1111111, which is not this PR's head/);
  });
});

test('known-issue lines: any heading level, never from a fence, never "None."', () => {
  const answer = [
    '### [P2] a defect',
    'The code:',
    '```js',
    '## Known issues',
    '- not an item, a quote',
    '```',
    '',
    '### Known issues',
    '- `a.js:3` the label wraps',
    '```sh',
    '# a comment, not a heading',
    '```',
    '- `b.js:9` a second line',
    '- None.',
  ].join('\n');
  const notes = sideNotesOf(answer);
  assert.match(notes, /^### Known issues/);
  assert.deepEqual(knownIssueLines(notes), ['`a.js:3` the label wraps', '`b.js:9` a second line']);
  assert.deepEqual(knownIssueLines(answer), ['`a.js:3` the label wraps', '`b.js:9` a second line']);
  assert.equal(sideNotesOf('### [P2] x\n```\n## Known issues\n```'), '');
  assert.deepEqual(knownIssueLines('Use ```js``` here.\n## Known issues\n- `a.js:1` one'), ['`a.js:1` one']);
  for (const none of ['None.', 'none', '**None**', 'Nothing to add.', 'N/A', 'No known issues.', '(none)', 'No issues found.', 'No known issues found.', 'No findings to report.']) assert.equal(saysNone(none), true, none);
  for (const item of ['None of the callers check it (a.js:1)', 'No retry on a 429 (b.js:2)']) assert.equal(saysNone(item), false, item);
  for (const f of ['review.mjs', 'lib/direct.mjs']) assert.match(fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'), /sideNotes: sideNotesOf\(answer\)/);
});

test("a run that was no review has no known issues", () => {
  const answer = '## Known issues\n- `a.js:1` a thing';
  assert.deepEqual(knownIssuesOf(answer, 'FAIL (exit 1)'), []);
  assert.deepEqual(knownIssuesOf(answer, 'FAIL (2 critical findings)'), ['`a.js:1` a thing']);
  assert.deepEqual(knownIssuesOf(answer, 'PASS'), ['`a.js:1` a thing']);
  const failed = sonnetAt(H2, { gate: 'FAIL (read none of the 3 changed files)', knownIssues: ['`a.js:1` a thing'] });
  assert.deepEqual(knownOf({ sonnet: failed }), []);
  assert.equal(knownOf({ sonnet: { ...failed, gate: 'PASS' } }).length, 1);
  assert.equal(knownOf({ gemini: geminiAt(H2, { gate: 'FAIL (no findings and no "NO FINDINGS": not a review)', sideNotes: answer }) }).length, 0);
  for (const f of ['lib/local-review.mjs', 'codex-train.mjs', 'lib/claude-train-pr.mjs']) assert.match(fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'), /knownIssues: knownIssuesOf\(answer, /);
});

test('a forbidden-tool run on a change with nothing to read is a review', () => {
  const gate = 'FAIL (a tool outside the read allowlist)';
  assert.equal(reviewHappened(gate, { changedRead: 0, readable: 0 }), true);
  assert.equal(reviewHappened(gate, { changedRead: 0, unreadChanged: [] }), true);
  assert.equal(reviewHappened(gate, { changedRead: 0, changedFiles: 0 }), true);
  assert.equal(reviewHappened(gate, { changedRead: 0, readable: 2 }), false);
  assert.equal(reviewHappened(gate, { changedRead: 0, unreadChanged: ['a.js'] }), false);
  const none = 'FAIL (reviewed without reading any file)';
  assert.equal(reviewHappened(none, { changedRead: 0, readable: 0 }), true);
  assert.equal(reviewHappened(none, { changedRead: 0, readable: 3 }), false);
  assert.equal(reviewHappened(none, { changedRead: 0, unreadChanged: Array(15).fill('x.js') }), false);
  assert.equal(reviewHappened(none, null), false);
});

test('the per-head copy is kept where the car report reads, and never throws', () => {
  withCache((reviews, dir) => {
    const elsewhere = path.join(dir, 'elsewhere', 'codex-9');
    const file = keepPerHead(elsewhere, 'codex', 9, { head: H1, gate: 'PASS' });
    assert.equal(file, path.join(reviews, `codex-9-${H1}.json`));
    assert.ok(fs.existsSync(file));
    const blocked = path.join(dir, 'a-file');
    fs.writeFileSync(blocked, 'x');
    const was = process.stderr.write;
    let said = '';
    process.stderr.write = (s) => ((said += s), true);
    try {
      assert.equal(keepPerHead(elsewhere, 'codex', 9, { head: H1 }, path.join(blocked, 'inside')), null);
    } finally {
      process.stderr.write = was;
    }
    assert.match(said, /was not kept/);
  });
});

test("a round Gemini alone reviewed takes no place, and its real P1 still blocks", () => {
  const geminiOnly = { head: H1, sonnet: ran({ gate: 'FAIL (exit 1)' }), gemini: ran(), findings: [{ id: 'G1', model: 'Gemini', kind: 'kept', severity: 'P1', verdict: 'real' }] };
  const sonnetRound = { head: H2, sonnet: ran(), findings: [] };
  assert.equal(countsAsRound(geminiOnly), false);
  assert.deepEqual(ladderNumbers([geminiOnly, sonnetRound]), [null, 1]);
  assert.equal(readyToDeploy({ rounds: [geminiOnly], testsPassed: true, head: H1 }), false);
  assert.equal(readyToDeploy({ rounds: [sonnetRound, { ...geminiOnly, head: H3 }], testsPassed: true, head: H3 }), false, "an uncounted round's real P1 blocks");
  assert.equal(readyToDeploy({ rounds: [geminiOnly, sonnetRound], testsPassed: true, head: H2 }), true, "Sonnet's review of the fix is round 1, clean");
  const r = (round, head, reviewer, gate = 'PASS') => ({ round: String(round), head, reviewer, gate });
  assert.deepEqual(roundsByRule([r(1, H1, 'sonnet', 'FAIL (exit 1)'), r(1, H1, 'gemini'), r(2, H2, 'sonnet')]), []);
});

test("a pipe in a known issue's title stays in its cell", () => {
  assert.equal(cellCode('a | b'), '` a \\| b `');
  const sonnet = sonnetAt(H2, { knownIssues: ['`a.js:1` x | y'] });
  const body = renderCar({ pr: 860, head: H2, tests, sonnet, rows: findingsOf({ sonnet }), known: knownOf({ sonnet }), version: null });
  const line = body.split('\n').find((l) => l.startsWith('| SK1 |'));
  assert.equal(line.split(/(?<!\\)\|/).length - 2, 6, 'six cells');
});

test("a rerun of a failed on-time Gemini review lands as its round's late review", () => {
  withCache((reviews) => {
    const view = { headRefName: 'fix/860-x', headRefOid: H2, title: 'x (#860)', commits: [{ oid: H1 }, { oid: H2 }] };
    const failed = { ...ran({ gate: 'FAIL (reviewed without reading any file)', changedRead: 0 }) };
    put(path.join(reviews, 'rounds-860.json'), [{ head: H1, recordedAt: '2026-10-16T00:00:00.000Z', sonnet: ran(), gemini: failed, findings: [], known: [] }]);
    put(path.join(reviews, `gemini-860-${H1}.json`), geminiAt(H1));
    const car = buildCar({ pr: 860, view });
    assert.deepEqual(car.lateRows.map((r) => r.id), ['R1G1']);
    assert.equal(car.rounds[0].gemini.late, true);
    put(path.join(reviews, `gemini-860-${H1}.json`), geminiAt(H1, { gate: 'FAIL (reviewed without reading any file)', changedRead: 0, unreadChanged: ['a.js'], kept: [] }));
    put(path.join(reviews, 'rounds-860.json'), [{ head: H1, recordedAt: '2026-10-16T00:00:00.000Z', sonnet: ran(), gemini: failed, findings: [], known: [] }]);
    assert.equal(buildCar({ pr: 860, view }).late.length, 0);
  });
});

test('a head pushed back to an older round keeps the later rounds at their own R<n>', () => {
  const A = { head: H1, sonnet: ran(), findings: [{ id: 'S1', model: 'Sonnet', kind: 'kept', severity: 'P2', title: 'a', where: 'a.js:1', verdict: 'real', also: [] }], known: [] };
  const B = { head: H2, sonnet: ran(), findings: [], known: [] };
  const C = { head: H3, sonnet: ran(), findings: [{ id: 'S1', model: 'Sonnet', kind: 'kept', severity: 'P2', title: 'c', where: 'c.js:1', verdict: 'pending', also: [] }], known: [{ id: 'SK1', model: 'Sonnet', kind: 'known', severity: 'P3', title: 'k', where: 'k.js:1', verdict: 'pending', also: [] }] };
  const body = renderCar({ pr: 860, head: H2, tests, rows: [], version: null, earlier: [A, B, C] });
  assert.match(body, /^\| R3S1 \|/m);
  assert.match(body, /^\| R3SK1 \|/m);
  assert.doesNotMatch(body, /^\| R2S1 \|/m);
  assert.deepEqual(pendingEarlier([A, B, C], H2), ['R3S1']);
});
