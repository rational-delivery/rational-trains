import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { buildCar } from '../car-report.mjs';
import { refusal } from '../known-issue.mjs';
import { fixesToVerify, kindsToGive, LADDER, P2_KINDS, p2KindOf, reviewsHold, round4Refusal, startRefusal } from '../lib/ladder.mjs';
import { parseVerdict } from '../lib/report-findings.mjs';
import { roundRows } from '../lib/report-rounds.mjs';
import { answerOf, kindsPart, toJudge } from '../verify-findings.mjs';
import { execution, recordAuthor } from '../../lib/execution-identity.mjs';
import { reviewsDir } from '../../lib/reviewers.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';
import { reviewsRefusal } from '../../train/queue-reviews.mjs';

const [H1, H2, H3, H4] = ['1', '2', '3', '4'].map((c) => c.repeat(40));
const DEV = execution('claude-code', '82cb2feb-6802-4866-aa0e-88954db14d38', 'ad288cbf85721a5fc');
const VERIFIER = execution('claude-code', '5e1f0000-0000-4000-8000-000000000001', null, 'claude-sonnet-5-5');
const dev = { host: 'claude-code', session: 'aaaa1111-0000', agent: 'lane1', role: 'developer' };
const verifier = { host: 'claude-code', session: 'bbbb2222-0000', agent: null };
const sonnetRound = (head, findings = []) => ({ head, sonnet: { ran: true, gate: 'PASS' }, findings, authors: [dev] });
const p2 = (p2Kind, extra = {}) => ({ id: 'S1', kind: 'kept', severity: 'P2', verdict: 'real', by: verifier, ...(p2Kind ? { p2Kind } : {}), ...extra });
const car = (last, finding) => (last === 2 ? [sonnetRound(H1), sonnetRound(H2, [finding])] : [sonnetRound(H1, [{ ...p2('other', { id: 'S9' }) }]), sonnetRound(H2, [{ ...p2('other', { id: 'S8', severity: 'P1' }) }]), sonnetRound(H3, [finding])]);

// protects: a last round's own P2 merged unfixed, or any other P2 held, on either configured last round
test("[2164-f30740] the ladder holds a last round's own P2 until verified fixed at the head, never another P2", () => {
  for (const [last, at, next] of [[2, H2, H3], [3, H3, H4]]) {
    const id = `R${last}S1`;
    for (const kind of ['regression', 'in-subject']) {
      assert.equal(reviewsHold({ rounds: car(last, p2(kind)), head: at, lastRound: last }), `round ${last}, the last, has a verified real P1 or P2 of its own (#2164) not yet fixed: ${id}`, `${kind}, round ${last}`);
      assert.match(reviewsHold({ rounds: car(last, p2(kind)), head: next, lastRound: last }), new RegExp(`^round ${last}, the last, has a verified real P1 or P2 of its own \\(#2164\\) not verified fixed at ${next.slice(0, 7)}: ${id}; .*#1575\\)$`), 'a head that moved is no fix');
      assert.deepEqual(fixesToVerify({ rounds: car(last, p2(kind)), head: next, lastRound: last }), [id], 'offered to the verifier as a fix');
      assert.equal(reviewsHold({ rounds: car(last, p2(kind, { fixed: { head: next, by: verifier } })), head: next, lastRound: last }), null, 'verified fixed at the head');
      assert.match(reviewsHold({ rounds: car(last, p2(kind, { fixed: { head: next, by: { ...dev, agent: null } } })), head: next, lastRound: last }), /not verified fixed/, "the car's own session is no verifier");
      assert.match(reviewsHold({ rounds: car(last, p2(kind, { fixed: { head: next, by: verifier } })), head: H4.replace(/4/g, '5'), lastRound: last }), /not verified fixed at 5555555/, 'a commit after the re-read wants it again');
    }
    assert.equal(reviewsHold({ rounds: car(last, p2('other')), head: at, lastRound: last }), null, `another P2, round ${last}`);
    assert.equal(reviewsHold({ rounds: car(last, p2('other')), head: next, lastRound: last }), null);
    assert.deepEqual(fixesToVerify({ rounds: car(last, p2('other')), head: next, lastRound: last }), []);
    assert.deepEqual(kindsToGive({ rounds: car(last, p2('other')), head: next, lastRound: last }), []);
  }
  assert.equal(reviewsHold({ rounds: car(2, { ...p2('regression'), id: 'S2', severity: 'P1' }), head: H2, lastRound: 2 }), 'round 2, the last, has a verified real P1 not yet fixed: R2S2', 'a P1 alone keeps its words');
  assert.match(reviewsHold({ rounds: [sonnetRound(H1, [p2('other')])], head: H1, lastRound: 2 }), /^round 1 has a verified real blocking finding: R1S1; its fix is reviewed in round 2$/, "round 1's P2 blocks whatever its kind");
});

// protects: a P2 judged before #2164 read as another subject and merged, its kind never given
test('[2164-f30740] a last-round P2 of no known kind holds the release until a fresh session gives it one', () => {
  assert.deepEqual(['regression', 'in-subject', 'other', undefined, 'mine'].map((k) => p2KindOf({ p2Kind: k })), ['regression', 'in-subject', 'other', 'unknown', 'unknown']);
  for (const [last, at] of [[2, H2], [3, H3]]) {
    const why = `round ${last}, the last, has a verified real P2 of no known kind: R${last}S1; a session that did not write the car says whether it is the car's own regression, in its subject, or other (verify-findings.mjs, #2164)`;
    assert.equal(reviewsHold({ rounds: car(last, p2(null)), head: at, lastRound: last }), why);
    assert.equal(reviewsHold({ rounds: car(last, p2(null)), head: H4.replace(/4/g, '6'), lastRound: last }), why, 'and after a later commit');
    assert.deepEqual(kindsToGive({ rounds: car(last, p2(null)), head: at, lastRound: last }), [`R${last}S1`]);
  }
  assert.deepEqual(kindsToGive({ rounds: car(2, p2(null)), head: H2, lastRound: 3 }), [], 'not the last round: its P2 is fixed and reviewed anyway');
  assert.equal(reviewsHold({ rounds: car(2, p2(null, { severity: 'P3' })), head: H2, lastRound: 2 }), null, 'a P3 takes no kind');
});

// protects: the kind lost between the verifier's answer, the --verdict argument, the store, the saved rounds and the journal
test('[2164-f30740] the verifier-to-gate flow: kind given, kept through a rebuild and the journal, fix verified at the head', () => {
  assert.deepEqual(parseVerdict('R2S1=real@in-subject:a.js:1'), ['R2S1', { verdict: 'real', note: 'a.js:1', p2Kind: 'in-subject' }]);
  assert.deepEqual(parseVerdict('S1=real'), ['S1', { verdict: 'real', note: '' }]);
  for (const bad of ['S1=false@other:x', 'S1=real@mine:x', 'R2S1=fixed@regression']) assert.throws(() => parseVerdict(bad), /a real P2's kind/, bad);
  const answer = (v) => `\`\`\`json\n${JSON.stringify(v)}\n\`\`\``;
  const said = [{ id: 'S1', verdict: 'real', kind: 'regression', evidence: 'a.js:1 +  drop the guard', note: 'a.js:1 has no guard' }, { id: 'S2', verdict: 'real', kind: 'other', evidence: 'x', note: 'n' }, { id: 'S3', verdict: 'false', kind: 'other', note: 'no' }];
  assert.deepEqual(answerOf(answer(said), ['S1', 'S2', 'S3'], [], { p2s: ['S1', 'S3'] }), ['S1=real@regression:a.js:1 has no guard · regression: a.js:1 + drop the guard', 'S2=real:n', 'S3=false:no'], 'a kind only for a real P2 asked about');
  assert.deepEqual(answerOf(answer([{ id: 'S1', verdict: 'real', kind: 'theirs', note: 'n' }]), ['S1'], [], { p2s: ['S1'] }), ['S1=real:n'], 'a kind it does not take is unknown');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p2-2164-'));
  const before = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = dir;
  try {
    fs.mkdirSync(reviewsDir(), { recursive: true });
    recordAuthor(2164, DEV);
    const none = path.join(dir, 'none.json');
    const sonnet = (head, kept = []) => {
      const file = path.join(dir, `sonnet-${head.slice(0, 1)}.json`);
      fs.writeFileSync(file, JSON.stringify({ kind: 'claude-review', model: 'claude-sonnet-5-5', head, gate: kept.length ? 'FAIL (1 critical finding)' : 'PASS (no findings)', kept, dropped: [], stray: [], changedRead: 1, readable: 1, seconds: 60 }));
      return file;
    };
    const view = (head) => ({ headRefName: 'feat/2164-last-round-own-p2', headRefOid: head, title: 'x (#2164)', commits: [H1, H2, H3, H4].map((oid) => ({ oid })) });
    const run = (head, s, verdict = []) => {
      const c = buildCar({ pr: 64, view: view(head), a: { sonnet: s, gemini: none, codex: none, tests: none, verdict, by: VERIFIER }, at: '2026-12-11T10:00:00.000Z', last: 2 });
      fs.writeFileSync(c.files.rounds, JSON.stringify(c.rounds));
      fs.writeFileSync(c.files.verdicts, JSON.stringify(c.store));
      return c;
    };
    run(H1, sonnet(H1));
    const s2 = sonnet(H2, [{ severity: 'P2', title: 'the guard is gone', where: 'a.js:1', text: 'a.js:1 lost its guard' }]);
    const legacy = run(H2, s2, ['S1=real:a.js:1 has no guard']);
    assert.match(String(reviewsRefusal({ pr: 64, head: H2, file: legacy.files.rounds, lastRound: () => 2 })), /round 2, the last, has a verified real P2 of no known kind: R2S1;/, 'the queue holds the legacy P2');
    const items = toJudge({ now: { sonnet: { ran: true } }, rows: legacy.rows, known: [], late: [], rounds: legacy.rounds }, H2, [DEV], { saved: legacy.rounds, kinds: kindsToGive({ rounds: legacy.rounds, head: H2, lastRound: 2 }) });
    assert.deepEqual(items.map((x) => [x.id, x.fix ?? false]), [['S1', false]], 'offered again for its kind, not as a fix');
    assert.match(refusal('S1', { ...legacy.rounds[1].findings[0], round: 2 }, 2), /with no kind recorded is not filed until a session that did not write the car gives it one/);

    const kinded = run(H2, s2, ['S1=real@regression:a.js:1 has no guard · regression: the diff drops it']);
    assert.match(kinded.body, /\| real \(regression\): a\.js:1 has no guard/);
    assert.equal(reviewsHold({ rounds: kinded.rounds, head: H2, lastRound: 2 }), 'round 2, the last, has a verified real P1 or P2 of its own (#2164) not yet fixed: R2S1');
    const reloaded = roundRows({ pr: 64, rounds: kinded.rounds, recordedAt: 't', source: 'test' }).map((r) => JSON.parse(r.body));
    assert.equal(reloaded[1].findings[0].p2Kind, 'regression', "the journal's copy keeps the kind");
    fs.writeFileSync(kinded.files.rounds, JSON.stringify(reloaded));
    const moved = run(H3, s2);
    assert.equal(moved.rounds[1].findings[0].p2Kind, 'regression', 'a rebuild at the next head keeps it');
    assert.deepEqual(fixesToVerify({ rounds: moved.rounds, head: H3, lastRound: 2 }), ['R2S1']);
    assert.match(String(reviewsRefusal({ pr: 64, head: H3, file: moved.files.rounds, lastRound: () => 2 })), /not verified fixed at 3333333: R2S1;/);
    assert.match(refusal('R2S1', { ...moved.rounds[1].findings[0], round: 2 }, 2), /own regression is fixed by the car at its head, not filed as a known issue \(#2164\)/);

    const fixed = run(H3, s2, ['R2S1=fixed:a.js:1 checks the guard again']);
    assert.deepEqual([fixed.rounds[1].findings[0].p2Kind, fixed.rounds[1].findings[0].fixed.head], ['regression', H3]);
    assert.equal(reviewsRefusal({ pr: 64, head: H3, file: fixed.files.rounds, lastRound: () => 2 }), null);
    assert.match(String(reviewsHold({ rounds: fixed.rounds, head: H4, lastRound: 2 })), /not verified fixed at 4444444: R2S1;/, 'a commit after the fix wants it read again');

    const other = run(H3, s2, ['R2S1=real@other:a.js:1 · other: the guard is another car\'s']);
    assert.deepEqual([other.rounds[1].findings[0].p2Kind, other.rounds[1].findings[0].fixed], ['other', undefined], 'a new kind takes the fix proof with it');
    assert.equal(reviewsRefusal({ pr: 64, head: H3, file: other.files.rounds, lastRound: () => 2 }), null);
    assert.equal(refusal('R2S1', { ...other.rounds[1].findings[0], round: 2 }, 2), null, 'filed as a known issue');
  } finally {
    if (before === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: a verifier asked a P2's kind with neither the car's issue nor its diff, handed a credential in them, or calling other past a cut
test('[2164-f30740] the verifier is handed the car issue and its diff only where a P2 is asked', () => {
  const reads = [];
  const read = (diff, ok = true) => (files) => {
    reads.push(files);
    return { subject: '#2164 the subject\n\nthe car names a.js', base: 'origin/train/0.8.4', diff, read: ok };
  };
  assert.deepEqual(kindsPart([{ severity: 'P1' }, { severity: 'P2', fix: true }], read('x')), { text: '', kinds: P2_KINDS });
  assert.equal(reads.length, 0, 'nothing read for a P1 or a fix check');
  const part = kindsPart([{ severity: 'P2', where: 'a.js:3' }, { severity: 'P2', where: '(no place named)' }, { severity: 'P1', where: 'b.js:1' }], read('+ the line'));
  assert.deepEqual(reads.at(-1), ['a.js'], "the diff of the files the asked P2s name");
  assert.deepEqual(part.kinds, P2_KINDS);
  for (const words of ['regression', 'in-subject', 'other', '#2164 the subject', 'the car names a.js', 'The car\'s diff against origin/train/0.8.4:', '+ the line']) assert.ok(part.text.includes(words), words);
  const token = ['ghp', 'a1B2'.repeat(9)].join('_');
  assert.ok(!kindsPart([{ severity: 'P2' }], read(`- const key = '${token}';`)).text.includes(token), 'a credential in the diff is scrubbed');
  for (const partial of [kindsPart([{ severity: 'P2' }], read('y'.repeat(90_000))), kindsPart([{ severity: 'P2' }], read('(the diff could not be read: x)', false))]) {
    assert.deepEqual(partial.kinds, ['regression', 'in-subject'], 'never other from a diff that is not whole');
    assert.match(partial.text, /This diff is not whole: no kind is "other" in this run/);
  }
  const said = '```json\n[{"id":"S1","verdict":"real","kind":"other","evidence":"past the cut","note":"n"}]\n```';
  assert.deepEqual(answerOf(said, ['S1'], [], { p2s: ['S1'], kinds: ['regression', 'in-subject'] }), ['S1=real:n'], 'its other is no kind, so the ladder holds the P2');
});

// protects: the refusals telling the developer every last-round P2 goes to the known-issues issue
test("[2164-f30740] the ladder's own words name the car's own P2", () => {
  assert.match(round4Refusal(7, [], 2), /only a verified real P1, or a P2 that is the car's own regression or in its subject \(#2164\), blocks it\.\nFix it and merge without another review round; another P2 is verified and appended/);
  assert.match(startRefusal({ pr: 7, head: H3, rounds: [sonnetRound(H1), sonnetRound(H2)], last: 2 }), /fix its verified real P1, or a P2 that is the car's own regression or in its subject \(#2164\), and merge without another review round; another P2/);
  assert.ok(LADDER[3].includes('a two-round car one that is its own regression or in its subject, at its head with no new round (#2164)'));
  assert.ok(LADDER[4].includes("verified real **P1**, and a **P2 that is the car's own regression or in its subject**"));
});

// protects: the rule said in one file and not the other, or its inventory line missing
test('[2164-dc1a7b] reviews.md and both copies of the train-review skill say the rule, and the inventory passes', () => {
  const read = (file) => fs.readFileSync(path.join(productRoot(), file), 'utf8').replace(/\s+/g, ' ');
  const rule = read('instructions/reviews.md');
  assert.ok(rule.includes("**A last round's real P2 that is the car's own regression, or in its subject, is fixed by the car at its head, with no new round** (#2164)"));
  for (const words of ['(#2203)', '`regression`', '`in-subject`', '`other`', 'never read as `other`']) assert.ok(rule.includes(words), words);
  for (const file of ['skills/train-review/SKILL.md', '.claude/skills/train-review/SKILL.md']) {
    const skill = read(file);
    assert.ok(skill.includes('**A real P2 takes its kind** (#2164)'), file);
    assert.ok(skill.includes('| a `real` P2 in the last round, `regression` or `in-subject` | fix before merging; no further round'), file);
    assert.ok(skill.includes('| a `real` P2 in the last round, `other` | append it to the known-issues issue; merge |'), file);
  }
  const check = spawnSync(process.execPath, [path.join(systemRoot(), 'lib/rules-inventory.mjs')], { encoding: 'utf8', cwd: productRoot() });
  assert.equal(check.status, 0, check.stdout + check.stderr);
});
