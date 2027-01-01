import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_ROUNDS, fixesToVerify, NEW_BY_KEY, GEMINI_LAST_ROUND, knownIssueLines, LAST_ROUND_NOTE, ladderStep, LADDER, LADDER_RULES, leftOut, MAX_ROUNDS, NOT_RUN_BY_RULE, placeOf, reviewsHold, reviewsLetMerge, round4Refusal, roundLabel, startRefusal } from '../lib/ladder.mjs';
import { CAR_LINES, carLines, lastRoundOf } from '../../train/settings.mjs';
import { readyToDeploy } from '../car-report.mjs';
import { refusal } from '../known-issue.mjs';
import { productRoot, systemPrefix } from '../../lib/system-root.mjs';
import { issueSaid } from '../../ci/test/fixtures/issue-gh.mjs';

const root = productRoot();
const DOCS = [`${systemPrefix()}skills/train-review/SKILL.md`, `${systemPrefix()}instructions/reviews.md`, '.github/ISSUE_TEMPLATE/autopilot-train.md', 'docs/designs/cloud-reviewer.md', '.claude/skills/train-review/SKILL.md', '.github/ISSUE_TEMPLATE/ambulance-train.md'];
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
/** A template's ladder cites no bare `#N`: rt#657 @param {string} file @param {string} line */
const asIn = (file, line) => (file.includes('ISSUE_TEMPLATE') ? line.replace(/ \(#\d+\)/g, '') : line);
const lines = (text) => text.split('\n').map((l) => l.trim());

test('the four documents carry the same ladder, word for word', () => {
  for (const file of DOCS) {
    const have = lines(read(file));
    for (const row of LADDER) assert.ok(have.includes(asIn(file, row)), `${file} is missing the ladder row: ${row}`);
    for (const rule of LADDER_RULES) assert.ok(have.includes(`- ${asIn(file, rule)}`) || have.some((l) => l.includes(asIn(file, rule))), `${file} is missing the rule: ${rule}`);
  }
});

// protects: the rule and the skill telling the conductor to judge "new" while the ladder computes it (#1594)
test('the rules and both copies of the skill say the ladder computes "new" from the keys', () => {
  for (const file of [DOCS[0], DOCS[1], DOCS[4]]) assert.ok(lines(read(file)).includes(`- ${NEW_BY_KEY}`), file);
});

test('the ladder says who reviews: Gemini in round 1 only, in all four documents', () => {
  const cells = (line) => line.split('|').slice(1, -1).map((c) => c.trim());
  assert.equal(cells(LADDER[0])[1], 'who reviews');
  assert.deepEqual(LADDER.slice(2).map((line) => cells(line).slice(0, 2)), [['**1**', 'Sonnet, and whoever `RT_CAR_REVIEWERS` adds (Codex and Gemini among them)'], ['**2, the last by default**', 'Sonnet alone'], ['**3**, only with `**Review rounds:** 3`', 'Sonnet alone'], ['4', '—']]);
  assert.equal(GEMINI_LAST_ROUND, 1);
  assert.deepEqual([1, 2, 3].map((n) => leftOut('gemini', n)), [false, true, true]);
  assert.ok([1, 2, 3].every((n) => !leftOut('sonnet', n)));
  const rule = LADDER_RULES.find((r) => r.startsWith('Gemini (#774) and Codex (#1567) review round 1 only.'));
  assert.deepEqual([1, 2, 3].map((n) => leftOut('codex', n)), [false, true, true]);
  assert.ok(rule, 'the rule line');
  assert.ok(rule.includes(`"${NOT_RUN_BY_RULE}"`), "the rule quotes the report's own words");
  assert.match(rule, /never a missing review, and never a reason to run a model again/);
  for (const file of DOCS) {
    const text = read(file);
    assert.ok(lines(text).some((l) => l.includes(asIn(file, rule))), `${file} is missing the rule: ${rule}`);
    assert.doesNotMatch(text, /by\s+Sonnet and Gemini together/, file);
    assert.ok(!lines(text).includes('| round | when it runs | what blocks the merge | everything else |'), `${file} still carries the table without "who reviews"`);
  }
  const skill = read(DOCS[0]);
  assert.match(skill, /gemini-agy\.mjs --pr <N> --detach \[--focus "\.\.\."\]\s+# Gemini, ROUND 1 ONLY/);
  assert.match(skill, /\*\*Rounds 2 and 3: start Sonnet only\*\* \(#774\)\. Do not run `gemini-agy\.mjs`/);
  assert.match(skill, /\| round 2 or 3 has no Gemini review \| nothing: that is the rule \(#774\)/);
});

test('no document asks for a review again because the PR moved, or for a manual round record', () => {
  for (const file of DOCS) {
    const text = read(file);
    assert.doesNotMatch(text, /stale: true`?: the PR moved past the reviewed commit\. Review again/i, file);
    assert.doesNotMatch(text, /Record the round \(`car-report\.mjs` without `--post`\) \*\*before\*\* pushing/, file);
  }
  assert.doesNotMatch(read(DOCS[0]), /a `real` P2\/P3 \| fix in this car/);
});

test('round 3 is the last, and round 4 is refused naming the rule', () => {
  assert.equal(MAX_ROUNDS, 3);
  assert.deepEqual(ladderStep(1), { round: 1, refused: false, note: null });
  assert.deepEqual(ladderStep(2), { round: 2, refused: false, note: null });
  assert.deepEqual(ladderStep(3), { round: 3, refused: false, note: LAST_ROUND_NOTE });
  assert.equal(ladderStep(4).refused, true);
  assert.match(LAST_ROUND_NOTE, /a verified real P1 blocks, and a P2 that is the car's own regression or in its subject \(#2164\); another P2 goes to the known-issues issue, P3 only if it fails silently/);
  const why = round4Refusal(625, ['/c/sonnet-625/pr-625/result.json']);
  assert.match(why, /there is no round 4 \(#600\)/);
  assert.match(why, /result\.json/);
  assert.equal(roundLabel(2), '2 / 3');
});

test('Known issues lines are read from their own section only', () => {
  const answer = [
    '**[P2]** something',
    '',
    '## Needs a test',
    '- not this one',
    '## Known issues',
    '- `Layout.js:461` still names FullCalendar.',
    '- The caption wraps at 360px',
    '  on the outer Fold screen.',
    '* `apps/web/src/config.js` points at flatlogic',
    '## Disputed design',
    '- not this either',
  ].join('\n');
  assert.deepEqual(knownIssueLines(answer), ['`Layout.js:461` still names FullCalendar.', 'The caption wraps at 360px on the outer Fold screen.', '`apps/web/src/config.js` points at flatlogic']);
  assert.deepEqual(knownIssueLines('## Known issues (below P2):\n1. one\n2) two\n• three\n'), ['one', 'two', 'three']);
  assert.deepEqual(knownIssueLines(''), []);
  assert.deepEqual(knownIssueLines(undefined), []);
  assert.equal(placeOf('`apps/web/src/components/Layout/styles.js:121` still defines'), 'apps/web/src/components/Layout/styles.js:121');
  assert.equal(placeOf('The caption wraps'), '(no place named)');
});

const H = (c) => c.repeat(40);
const sonnetRound = (head, findings = []) => ({ head, sonnet: { ran: true, gate: 'PASS' }, findings });

test('two rounds by default, three only by the car issue\'s line (#1776)', () => {
  assert.equal(DEFAULT_ROUNDS, 2);
  assert.deepEqual(ladderStep(2, 2), { round: 2, refused: false, note: LAST_ROUND_NOTE });
  assert.equal(ladderStep(3, 2).refused, true);
  assert.deepEqual(ladderStep(3, 3), { round: 3, refused: false, note: LAST_ROUND_NOTE });
  assert.equal(roundLabel(2, 2), '2 / 2');
  assert.match(round4Refusal(7, [], 2), /there is no round 3 \(#600, #1776: a third round wants a `\*\*Review rounds:\*\* 3` line/);
  const two = [sonnetRound(H('1')), sonnetRound(H('2'))];
  assert.match(startRefusal({ pr: 7, head: H('3'), rounds: two, last: 2 }), /no round 3 .* 3333333 would be one: 2 rounds/);
  assert.equal(startRefusal({ pr: 7, head: H('3'), rounds: two, last: 3 }), null);
  const p = (severity) => [sonnetRound(H('1'), [{ kind: 'kept', verdict: 'real', severity: 'P1' }]), sonnetRound(H('2'), [{ kind: 'kept', verdict: 'real', severity, p2Kind: 'other' }])];
  assert.equal(readyToDeploy({ rounds: p('P2'), testsPassed: true, head: H('2'), lastRound: 2 }), true, "a two-round car's round-2 P2 of another subject");
  assert.equal(readyToDeploy({ rounds: p('P2'), testsPassed: true, head: H('2'), lastRound: 3 }), false);
  assert.equal(readyToDeploy({ rounds: p('P1'), testsPassed: true, head: H('2'), lastRound: 2 }), false);
  assert.equal(refusal('S1', { kind: 'kept', severity: 'P2', round: 2, verdict: 'real', p2Kind: 'other' }, 2), null, "a two-round car's round-2 P2 of another subject is a known issue");
  assert.match(refusal('S1', { kind: 'kept', severity: 'P2', round: 2, verdict: 'real', p2Kind: 'other' }, 3), /only the last round's P2s are \(round 3 of this car\)/);
  assert.equal(CAR_LINES.reviewRounds, 'Review rounds');
  assert.deepEqual(carLines('**Review rounds:** 3\n\nThe reason: money code.', 9).set, { reviewRounds: 3 });
  for (const said of ['4', '1', 'three', '3 rounds']) assert.equal(carLines(`**Review rounds:** ${said}`, 9).refused[0]?.key, 'reviewRounds', said);
  const gh = (bodies) => (args) => (args[0] === 'pr' ? 'feat/1776-two-rounds' : issueSaid(bodies[args[2]]));
  assert.equal(lastRoundOf(9, { gh: gh({ 1776: '**Review rounds:** 3\n\nThe reason: money code.' }) }), 3);
  assert.equal(lastRoundOf(9, { gh: gh({ 1776: 'no line' }) }), 2);
  assert.equal(lastRoundOf(9, { gh: () => { throw new Error('offline'); } }), 2);
});

test('reviewsHold: why the reviews do not let a car merge, by the ladder (#1732)', () => {
  const real = (severity, id = 'S1') => ({ id, kind: 'kept', severity, verdict: 'real', ...(severity === 'P2' ? { p2Kind: 'other' } : {}) });
  assert.match(reviewsHold({ rounds: [] }), /^no counted round/);
  assert.match(reviewsHold({ rounds: [{ head: H('1'), gemini: { ran: true, gate: 'PASS' }, findings: [] }] }), /^no counted round/);
  assert.equal(reviewsHold({ rounds: 'not rounds' }), "no counted round: no gating review (Sonnet's) happened on any of its commits");
  assert.equal(reviewsHold({ rounds: [sonnetRound(H('1'), [{ id: 'S1', verdict: 'false' }]), sonnetRound(H('2'), [{ id: 'S2', verdict: 'pending' }])], head: H('2') }), 'a finding waits for its verdict: R2S2');
  assert.match(reviewsHold({ rounds: [{ head: H('1'), sonnet: { ran: true, gate: 'PASS' } }], head: H('1') }), /^round 1 \(1111111\) kept no findings list/);
  const geminiAfter = [sonnetRound(H('1')), { head: H('2'), gemini: { ran: true, gate: 'PASS' }, findings: [{ ...real('P1', 'G1'), model: 'Gemini' }] }];
  assert.equal(reviewsHold({ rounds: geminiAfter, head: H('2') }), 'a verified real finding after round 1 waits for a review of its fix: R2G1');
  assert.equal(reviewsHold({ rounds: [sonnetRound(H('1'), [real('P2', 'S4')])], head: H('2'), lastRound: 2 }), 'round 1 has a verified real blocking finding: R1S4; its fix is reviewed in round 2');
  const two = (severity) => [sonnetRound(H('1'), [real('P1')]), sonnetRound(H('2'), [real(severity, 'S2')])];
  assert.equal(reviewsHold({ rounds: two('P1'), head: H('2'), lastRound: 2 }), 'round 2, the last, has a verified real P1 not yet fixed: R2S2');
  assert.match(reviewsHold({ rounds: two('P1'), head: H('3'), lastRound: 2 }), /^round 2, the last, has a verified real P1 not verified fixed at 3333333: R2S2;/, 'a head that moved is no fix');
  assert.equal(reviewsHold({ rounds: two('P2'), head: H('2'), lastRound: 2 }), null, "a two-round car's round-2 P2 of another subject is a known issue");
  assert.match(reviewsHold({ rounds: two('P2'), head: H('2'), lastRound: 3 }), /^round 2 has a verified real blocking finding: R2S2/);
  assert.equal(reviewsLetMerge({ rounds: [sonnetRound(H('1'))], head: H('1') }), true);
  assert.equal(reviewsLetMerge({ rounds: two('P2'), head: H('2'), lastRound: 3 }), false);
});

// protects: a last-round real P1 merged by any later commit, a typo fix included, with nothing reading it again (#1575)
test('reviewsHold: a last-round real P1 is released only by a fix verified at the current head, by a session that did not write the car (#1575)', () => {
  const dev = { host: 'claude-code', session: 'aaaa1111-0000', agent: 'lane1', role: 'developer' };
  const verifier = { host: 'claude-code', session: 'bbbb2222-0000', agent: null };
  const p1 = (fixed) => ({ id: 'S1', kind: 'kept', severity: 'P1', verdict: 'real', by: verifier, ...(fixed ? { fixed } : {}) });
  const rounds = (fixed) => [{ ...sonnetRound(H('1')), authors: [dev] }, { ...sonnetRound(H('2'), [p1(fixed)]), authors: [dev] }];
  const hold = (fixed, head = H('3')) => reviewsHold({ rounds: rounds(fixed), head, lastRound: 2 });
  const why = /^round 2, the last, has a verified real P1 not verified fixed at 3333333: R2S1; a session that did not write the car re-reads each at this head \(verify-findings\.mjs, #1575\)$/;
  assert.match(hold(null), why, 'the head moved, no fix recorded');
  assert.equal(hold({ head: H('3'), by: verifier }), null, 'verified fixed at the current head');
  assert.match(hold({ head: H('4'), by: verifier }), why, 'verified fixed at an older head');
  assert.match(hold({ head: H('3'), by: { ...dev, agent: null } }), why, "a fix the car's own session recorded");
  assert.match(hold({ head: H('3') }), why, 'a fix that names no verifier');
  assert.equal(hold({ head: H('2'), by: verifier }, H('2')), 'round 2, the last, has a verified real P1 not yet fixed: R2S1');
  assert.deepEqual(fixesToVerify({ rounds: rounds(null), head: H('3'), lastRound: 3 }), [], 'before the last round the ladder reviews the fix');
  assert.deepEqual(fixesToVerify({ rounds: rounds(null), head: H('3'), lastRound: 2 }), ['R2S1']);
});

// protects: a late review's real finding on round 1, judged once round 2 counted, merged with no fix read (#1615)
test("reviewsHold: a late finding of an earlier counted round holds until a non-author verifies it fixed at the head (#1615)", () => {
  const dev = { host: 'claude-code', session: 'aaaa1111-0000', agent: 'lane1', role: 'developer' };
  const verifier = { host: 'claude-code', session: 'bbbb2222-0000', agent: null };
  const late = (extra = {}) => ({ id: 'C1', kind: 'kept', severity: 'P1', verdict: 'real', by: verifier, ...extra });
  const rounds = (extra) => [{ ...sonnetRound(H('1')), lateFindings: [late(extra)], authors: [dev] }, { ...sonnetRound(H('2')), authors: [dev] }];
  const why = /^a late review's verified real finding of an earlier round is not verified fixed at 2222222: R1C1; a session that did not write the car re-reads each at this head/;
  assert.match(reviewsHold({ rounds: rounds(), head: H('2'), lastRound: 2 }), why);
  assert.deepEqual(fixesToVerify({ rounds: rounds(), head: H('2'), lastRound: 2 }), ['R1C1'], 'offered to verify-findings as a fix check');
  assert.equal(reviewsHold({ rounds: rounds({ fixed: { head: H('2'), by: verifier } }), head: H('2'), lastRound: 2 }), null);
  assert.match(reviewsHold({ rounds: rounds({ fixed: { head: H('2'), by: { ...dev, agent: null } } }), head: H('2'), lastRound: 2 }), why, "the car's own session");
  assert.match(reviewsHold({ rounds: rounds({ severity: 'P2' }), head: H('2'), lastRound: 2 }), why, "round 1's rule: a P2 blocks");
  assert.equal(reviewsHold({ rounds: rounds({ severity: 'P3' }), head: H('2'), lastRound: 2 }), null);
  assert.equal(reviewsHold({ rounds: rounds({ verdict: 'false' }), head: H('2'), lastRound: 2 }), null);
});

// protects: a car whose developer judged its own findings false, let through by the queue (#1574)
test("reviewsHold: a verdict the car's developer session gave holds the merge, naming that session (#1574)", () => {
  const dev = { id: 'claude-code:aaaa1111-0000/lane1', host: 'claude-code', session: 'aaaa1111-0000', agent: 'lane1', model: null, role: 'developer' };
  const other = { id: 'claude-code:bbbb2222-0000', host: 'claude-code', session: 'bbbb2222-0000', agent: null, model: 'claude-sonnet-5-5' };
  const judged = (by) => [{ ...sonnetRound(H('1'), [{ id: 'S1', kind: 'kept', severity: 'P1', verdict: 'false', ...(by ? { by } : {}) }]), authors: [dev] }];
  assert.equal(reviewsHold({ rounds: judged({ ...dev, agent: null }), head: H('1') }), "a verdict was given by the car's own developer session claude-code:aaaa1111/lane1: R1S1; verify it again from a session that did not write the car (verify-findings.mjs, #1574)");
  assert.match(reviewsHold({ rounds: judged(dev), head: H('1') }), /own developer session claude-code:aaaa1111\/lane1: R1S1/);
  assert.equal(reviewsHold({ rounds: judged({ ...dev, agent: 'lane2' }), head: H('1') }), null, "another agent of the session is not this car's author");
  assert.equal(reviewsHold({ rounds: judged(other), head: H('1') }), null);
  assert.equal(reviewsHold({ rounds: judged(null), head: H('1') }), 'a verdict names no verifier: R1S1; verify it again from a session that did not write the car (verify-findings.mjs, #1574)');
  assert.match(reviewsHold({ rounds: [{ ...judged(other)[0], authors: [] }], head: H('1') }), /^the car's authors are not recorded, .*: R1S1; record its developer/);
  assert.equal(reviewsHold({ rounds: [sonnetRound(H('1'), [{ id: 'S1', kind: 'kept', severity: 'P1', verdict: 'false' }])], head: H('1') }), null, 'a round saved before #1574 names no authors');
});
