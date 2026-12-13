// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { authorOverwrite, buildCar, postedData } from '../car-report.mjs';
import { answerOf, argsOf, assertCheckout, authorsOfPr, checkoutRefusal, entryOf, modelOfRun, reportArgs, sessionArgs, sessionOut, stillJudged, textOf, toJudge, verdictsOf } from '../verify-findings.mjs';
import { reviewsHold } from '../lib/ladder.mjs';
import { authorsOf, execution, executionOf, recordAuthor } from '../../lib/execution-identity.mjs';
import { reviewsDir } from '../../lib/reviewers.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { reviewsRefusal } from '../../train/queue-reviews.mjs';
import { OLD_WORKTREE_PREFIX } from '../../lib/product.mjs';

const H1 = '1'.repeat(40);
const H2 = '2'.repeat(40);
const UUID = '82cb2feb-6802-4866-aa0e-88954db14d38';
const DEV = execution('claude-code', UUID, 'ad288cbf85721a5fc');
const CONDUCTOR = execution('claude-code', UUID);
const VERIFIER = execution('claude-code', '5e1f0000-0000-4000-8000-000000000001', null, 'claude-sonnet-5-5');

function inCache(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verifier-1574-'));
  const before = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = dir;
  try {
    return fn(dir);
  } finally {
    if (before === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// protects: an execution named by a credential, or a Codex shell taken for the Claude session that started it
test('#1574 each host adapter names its execution; a launcher\'s explicit identity wins, a Codex shell has none', () => {
  const claude = { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: UUID };
  assert.deepEqual(executionOf({ env: claude, cwd: '/r/.claude/worktrees/agent-ad288cbf85721a5fc' }), DEV);
  assert.deepEqual(executionOf({ env: claude, cwd: '/r/.claude/worktrees/agent-ad288cbf85721a5fc/sub' }), DEV);
  assert.deepEqual(executionOf({ env: claude, cwd: `/home/r/${OLD_WORKTREE_PREFIX}1574` }), CONDUCTOR, 'from the car worktree the agent is not known');
  assert.equal(executionOf({ env: { ...claude, RT_EXECUTION: `claude-code:${VERIFIER.session}`, RT_EXECUTION_MODEL: 'claude-sonnet-5-5' }, cwd: '/x' }).id, VERIFIER.id);
  assert.equal(executionOf({ env: { ...claude, CODEX_SANDBOX_NETWORK_DISABLED: '1' }, cwd: '/x' }), null);
  assert.equal(executionOf({ env: { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: '../../etc' }, cwd: '/x' }), null);
  assert.equal(executionOf({ env: { RT_EXECUTION: 'no spaces allowed: x' }, cwd: '/x' }), null);
  assert.equal(executionOf({ env: {}, cwd: '/x' }), null);
});

// protects: a lane that records itself twice, or a record nobody can read back
test('#1574 the authors of a car: recorded once each, read back, and by the command from the sandbox', () =>
  inCache(() => {
    recordAuthor(1574, DEV, { at: 't' });
    recordAuthor(1574, DEV, { at: 'later' });
    assert.deepEqual(authorsOf(1574), [{ ...DEV, role: 'developer', at: 't' }]);
    assert.deepEqual(authorsOf(9), []);
    const cli = path.join(systemRoot(), 'lib/execution-identity.mjs');
    const env = { ...process.env, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: UUID, RT_EXECUTION: '' };
    const r = spawnSync(process.execPath, [cli, '--author', '1575'], { env, cwd: os.tmpdir(), encoding: 'utf8' });
    assert.equal(r.stdout, `#1575's developer: claude-code:${UUID}\n`, r.stderr);
    assert.deepEqual(authorsOf(1575).map((a) => a.id), [CONDUCTOR.id]);
    const none = spawnSync(process.execPath, [cli], { env: { PATH: process.env.PATH, XDG_CACHE_HOME: process.env.XDG_CACHE_HOME }, encoding: 'utf8' });
    assert.equal(none.status, 1);
    assert.match(none.stderr, /this host gives no identity of this execution: set RT_EXECUTION=/);
  }));

// protects: a verifier lost on a refresh, a repost or an earlier round's verdict, so a developer's verdict reads as anyone's
test("#1574 the verifier travels with its verdict, and the queue holds one the car's developer gave, naming its session", () =>
  inCache((dir) => {
    const reviews = reviewsDir();
    fs.mkdirSync(reviews, { recursive: true });
    recordAuthor(1574, DEV);
    const none = path.join(dir, 'none.json');
    const sonnet = path.join(dir, 'sonnet.json');
    fs.writeFileSync(sonnet, JSON.stringify({ kind: 'claude-review', model: 'claude-sonnet-5-5', head: H1, gate: 'FAIL (1 critical finding)', kept: [{ severity: 'P1', title: 'the guard is gone', where: 'a.js:1', text: 'a.js:1 lost its guard' }], dropped: [], stray: [], changedRead: 1, readable: 1, seconds: 60 }));
    const view = (head) => ({ headRefName: 'feat/1574-non-author-verifier', headRefOid: head, title: 'x (#1574)', commits: [{ oid: H1 }, ...(head === H2 ? [{ oid: H2 }] : [])] });
    const a = { sonnet, gemini: none, codex: none, tests: none };
    const keep = (car) => {
      fs.writeFileSync(car.files.rounds, JSON.stringify(car.rounds));
      fs.writeFileSync(car.files.verdicts, JSON.stringify(car.store));
    };

    const own = buildCar({ pr: 74, view: view(H1), a: { ...a, verdict: ['S1=false:the guard moved'], by: CONDUCTOR } });
    assert.deepEqual(own.rounds[0].authors.map((x) => x.id), [DEV.id]);
    assert.equal(own.rounds[0].findings[0].by.id, CONDUCTOR.id);
    assert.equal(postedData(own.body).findings[0].by, CONDUCTOR.id);
    assert.match(own.body, /\*\*Verified by\*\* \(a session that did not write the car, #1574\): `claude-code:82cb2feb` \(S1\)\. The car's authors: `claude-code:82cb2feb\/ad288cbf`, developer\./);
    assert.match(String(reviewsHold({ rounds: own.rounds, head: H1 })), /^a verdict was given by the car's own developer session claude-code:82cb2feb\/ad288cbf: R1S1;/);
    keep(own);
    assert.match(String(reviewsRefusal({ pr: 74, head: H1, lastRound: () => 2 })), /do not let it merge: a verdict was given by the car's own developer session claude-code:82cb2feb\/ad288cbf: R1S1; .*verify-findings\.mjs --pr 74 --post/);

    const fresh = buildCar({ pr: 74, view: view(H1), a: { ...a, verdict: ['S1=false:the guard moved'], by: VERIFIER } });
    assert.equal(fresh.changed, true, 'the same verdict and note from another verifier is a change');
    assert.deepEqual(fresh.rounds[0].findings[0].by, VERIFIER);
    assert.equal(fresh.store.S1.by.id, VERIFIER.id);
    assert.equal(reviewsHold({ rounds: fresh.rounds, head: H1 }), null);
    assert.match(fresh.body, /`claude-code:5e1f0000` on `claude-sonnet-5-5` \(S1\)/);
    keep(fresh);
    assert.equal(reviewsRefusal({ pr: 74, head: H1, lastRound: () => 2 }), null);

    const repost = buildCar({ pr: 74, view: view(H1), a });
    assert.deepEqual(repost.rounds[0].findings[0].by, VERIFIER, 'a repost keeps the verifier');

    const later = buildCar({ pr: 74, view: view(H2), a: { ...a, verdict: ['R1S1=real:the guard is restored'], by: VERIFIER } });
    assert.deepEqual([later.rounds[0].findings[0].verdict, later.rounds[0].findings[0].by.id, later.store.R1S1.by.id], ['real', VERIFIER.id, VERIFIER.id]);
    assert.match(String(reviewsHold({ rounds: later.rounds, head: H2 })), /^round 1 has a verified real blocking finding: R1S1/);
    keep(later);
    assert.throws(() => buildCar({ pr: 74, view: view(H2), a: { ...a, verdict: ['R1S1=false:not a bug'], by: DEV } }), /^Error: R1S1: judged by a session that did not write the car, and this session could be its author/);
    const kept = buildCar({ pr: 74, view: view(H2), a });
    assert.deepEqual([kept.rounds[0].findings[0].verdict, kept.rounds[0].findings[0].by.id], ['real', VERIFIER.id], "the verifier's real stands");
  }));

// protects: a known-issue line judged by the car's own session going through unheld, so its verdict alone decides what is filed
test("[1828-6c4ee9] a verdict on a known-issue line by a session that wrote the car is held as a finding's is", () => {
  const rounds = (by) => [{ head: H1, authors: [{ ...DEV, role: 'developer' }], sonnet: { ran: true, gate: 'PASS (no findings)' }, findings: [], known: [{ id: 'SK1', model: 'Sonnet', kind: 'known', severity: 'P3', verdict: 'false', ...(by ? { by } : {}) }] }];
  assert.match(String(reviewsHold({ rounds: rounds(DEV), head: H1 })), /^a verdict was given by the car's own developer session claude-code:82cb2feb\/ad288cbf: R1SK1; verify it again/);
  assert.match(String(reviewsHold({ rounds: rounds(null), head: H1 })), /^a verdict names no verifier: R1SK1;/);
  assert.equal(reviewsHold({ rounds: rounds(VERIFIER), head: H1 }), null);
});

// protects: a late review's known-issue line judged by the car's own session, its verdict kept in the store alone, so nothing holds it (PR #1889's S1, C1)
test("[1828-6c4ee9] a late review's known-issue line keeps its verdict and verifier on its round, and the car's own session's verdict is held", () =>
  inCache((dir) => {
    const reviews = reviewsDir();
    fs.mkdirSync(reviews, { recursive: true });
    recordAuthor(1828, DEV);
    const ran = { ran: true, gate: 'PASS', kept: 0, real: 0, false: 0, design: 0, pending: 0, realCritical: 0, both: 0, seconds: 10, costUsd: 0.1 };
    fs.writeFileSync(path.join(reviews, 'rounds-75.json'), JSON.stringify([{ head: H1, recordedAt: '2026-11-30T10:00:00.000Z', sonnet: ran, places: [], findings: [], known: [] }]));
    fs.writeFileSync(path.join(reviews, `gemini-75-${H1}.json`), JSON.stringify({ head: H1, gate: 'PASS', kept: [], dropped: [], stray: [], sideNotes: '## Known issues\n- x.js:4 the caption is grey\n', seconds: 300, costUsd: 0.5 }));
    const none = path.join(dir, 'none.json');
    const sonnet = path.join(dir, 'sonnet.json');
    fs.writeFileSync(sonnet, JSON.stringify({ kind: 'claude-review', model: 'claude-sonnet-5-5', head: H2, gate: 'PASS', kept: [], knownIssues: [], dropped: [], stray: [], changedRead: 1, readable: 1, seconds: 10 }));
    const view = { headRefName: 'fix/1828-reviews-1', headRefOid: H2, title: 'x (#1828)', commits: [{ oid: H1 }, { oid: H2 }] };
    const car = (by) => buildCar({ pr: 75, view, a: { sonnet, gemini: none, codex: none, tests: none, verdict: ['R1GK1=false:it fails loudly'], by } });
    const own = car(DEV);
    assert.deepEqual(own.rounds[0].lateKnown.map((k) => [k.id, k.verdict, k.by.id]), [['GK1', 'false', DEV.id]]);
    assert.match(String(reviewsHold({ rounds: own.rounds, head: H2 })), /^a verdict was given by the car's own developer session claude-code:82cb2feb\/ad288cbf: R1GK1;/);
    assert.equal(reviewsHold({ rounds: car(VERIFIER).rounds, head: H2 }), null);
  }));

// protects: a locked test's author judging the findings on the car it wrote the test for, or the lane's own session recorded as its tester
test("[1740-8cd975] the tester is an author: recorded under its launcher's RT_EXECUTION alone, and the queue holds a verdict it gave on its car", () =>
  inCache((dir) => {
    const TESTER = execution('codex', '0f1e2d3c-4b5a-4968-8776-655443322110', null, 'gpt-5.5-codex');
    const cli = path.join(systemRoot(), 'lib/execution-identity.mjs');
    const lane = { ...process.env, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: UUID, RT_EXECUTION: '' };
    const as = (env, ...args) => spawnSync(process.execPath, [cli, '--author', '1740', ...args], { env, cwd: os.tmpdir(), encoding: 'utf8' });
    const refused = as(lane, '--role', 'tester');
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /a tester is recorded under the identity its launcher gave it, never this session's: set RT_EXECUTION=<host>:<session> \(#1740\)/);
    assert.notEqual(as(lane, '--role', 'reviewer').status, 0, 'a role no author has');
    assert.deepEqual(authorsOf(1740), [], 'neither recorded anything');
    assert.throws(() => recordAuthor(1740, DEV, { role: 'reviewer' }), /^Error: an author's role is one of developer, conductor, tester, not reviewer/);
    const tester = as({ ...lane, RT_EXECUTION: `codex:${TESTER.session}`, RT_EXECUTION_MODEL: 'gpt-5.5-codex' }, '--role', 'tester');
    assert.equal(tester.stdout, `#1740's tester: ${TESTER.id} (gpt-5.5-codex)\n`, tester.stderr);
    assert.equal(as(lane).status, 0);
    assert.deepEqual(authorsOf(1740).map((x) => [x.id, x.role, x.model]), [[TESTER.id, 'tester', 'gpt-5.5-codex'], [CONDUCTOR.id, 'developer', null]]);

    const none = path.join(dir, 'none.json');
    const sonnet = path.join(dir, 'sonnet.json');
    fs.writeFileSync(sonnet, JSON.stringify({ kind: 'claude-review', model: 'claude-sonnet-5-5', head: H1, gate: 'FAIL (1 critical finding)', kept: [{ severity: 'P1', title: 'the locked test asserts the old message', where: 'ci/test/bug-1740.test.mjs:9', text: 'ci/test/bug-1740.test.mjs:9 asserts the message the fix changes' }], dropped: [], stray: [], changedRead: 1, readable: 1, seconds: 60 }));
    const view = { headRefName: 'fix/1740-locked-tests-record', headRefOid: H1, title: 'x (#1740)', commits: [{ oid: H1 }] };
    const a = { sonnet, gemini: none, codex: none, tests: none };
    const own = buildCar({ pr: 1795, view, a: { ...a, verdict: ['S1=false:the test is right'], by: TESTER } });
    assert.deepEqual(own.rounds[0].authors.map((x) => x.role), ['tester', 'developer']);
    assert.match(String(reviewsHold({ rounds: own.rounds, head: H1 })), /^a verdict was given by the car's own tester session codex:0f1e2d3c: R1S1; verify it again from a session that did not write the car/);
    const fresh = buildCar({ pr: 1795, view, a: { ...a, verdict: ['S1=false:the test is right'], by: VERIFIER } });
    assert.equal(reviewsHold({ rounds: fresh.rounds, head: H1 }), null, 'a session that wrote neither the code nor the test');
  }));

// protects: an author's --verdict rolling a non-author's `real` again: toJudge reopened it for a new verifier (#1615)
test("#1615 an author's verdict never replaces a non-author verifier's, on the head's own finding or a saved round's", () =>
  inCache(() => {
    const store = { S1: { verdict: 'real', note: '', by: VERIFIER, title: 't', where: 'a.js:1', head: H1 } };
    const rows = [{ id: 'S1', title: 't', where: 'a.js:1', head: H1 }];
    const o = (v, over = {}) => ({ given: [['S1', v]], toRounds: [], rows, stored: store, authors: [DEV], ...over });
    assert.throws(() => authorOverwrite(o({ verdict: 'false', by: DEV })), /^Error: S1: judged by a session that did not write the car/);
    assert.throws(() => authorOverwrite(o({ verdict: 'false', by: CONDUCTOR })), /S1: judged/, "the conductor shares its lanes' session");
    assert.throws(() => authorOverwrite(o({ verdict: 'false' })), /S1: judged/, 'a verdict that names no session could be an author');
    assert.equal(authorOverwrite(o({ verdict: 'false', by: VERIFIER })), undefined, 'a non-author may judge again');
    assert.equal(authorOverwrite(o({ verdict: 'fixed', by: DEV })), undefined, "a fix is fixedAt's to refuse, beside the real");
    assert.equal(authorOverwrite(o({ verdict: 'false', by: DEV }, { authors: [] })), undefined, 'no authors recorded: the queue holds the car anyway');
    assert.equal(authorOverwrite(o({ verdict: 'false', by: DEV }, { rows: [{ ...rows[0], title: 'another' }] })), undefined, 'a stored verdict of another finding under the id');
    assert.equal(authorOverwrite(o({ verdict: 'false', by: DEV }, { stored: { S1: { ...store.S1, by: CONDUCTOR } } })), undefined, "an author's verdict an author replaces");
    const own = { head: H1, findings: [{ id: 'S1', title: 't', where: 'a.js:1', verdict: 'real', by: VERIFIER }] };
    const reused = { S1: { ...store.S1, head: H2, title: 'another', by: DEV } };
    assert.throws(() => authorOverwrite(o({ verdict: 'false', by: DEV }, { stored: reused, own })), /S1: judged/, "the PR back at H1, the store's S1 another head's: the round's own copy");
    assert.equal(authorOverwrite(o({ verdict: 'false', by: DEV }, { stored: reused, own: { ...own, head: H2 } })), undefined, "another head's round");
    const saved = [['R1S1', { verdict: 'false', by: DEV }, { item: { verdict: 'real', by: VERIFIER } }]];
    assert.throws(() => authorOverwrite({ given: saved.map(([id, v]) => [id, v]), toRounds: saved, rows: [], stored: {}, authors: [DEV] }), /^Error: R1S1: judged/);
    assert.equal(authorOverwrite({ given: [['R1S1', { verdict: 'false', by: DEV }]], toRounds: [['R1S1', {}, { item: { verdict: 'pending' } }]], rows: [], stored: {}, authors: [DEV] }), undefined);
  }));

// protects: the verifier given a finding it was not asked, a verdict car-report does not take, or the judged ones again
test("#1574 the verifier's work: what it is given, what its answer gives car-report, the model that answered", () => {
  const row = (id, over = {}) => ({ id, model: 'Sonnet', kind: 'kept', severity: 'P1', title: 't', where: 'a.js:1', head: H2, verdict: 'pending', also: [], ...over });
  const car = {
    now: { sonnet: { ran: true }, codex: { ran: false } },
    rows: [row('S1'), row('S2', { verdict: 'false', by: VERIFIER }), row('S3', { verdict: 'false', by: CONDUCTOR }), row('C1', { model: 'Codex' })],
    known: [row('SK1', { kind: 'known', verdict: 'real', by: VERIFIER })],
    late: [{ rows: [row('R1C1', { model: 'Codex', head: H1 })], known: [] }],
    rounds: [{ head: H1, findings: [{ ...row('S1'), verdict: 'false' }] }, { head: H2, findings: [] }],
  };
  const items = toJudge(car, H2, [DEV], { saved: [{ head: H1 }] });
  assert.deepEqual(items.map((x) => [x.id, x.bare, x.head]), [['S1', 'S1', H2], ['S3', 'S3', H2], ['R1C1', 'C1', H1], ['R1S1', 'S1', H1]]);
  const answer = 'I read them.\n\n```json\n[{"id":"S1","verdict":"real","note":"a.js:1\\n  has no guard"},{"id":"S9","verdict":"real"},{"id":"S3","verdict":"maybe"},{"id":"R1S1","verdict":"false"}]\n```\n';
  assert.deepEqual(answerOf(answer, items.map((x) => x.id)), ['S1=real:a.js:1 has no guard', 'R1S1=false']);
  assert.throws(() => answerOf('```json\n{"id":"S1"}\n```', ['S1']), /not a list/);
  assert.equal(modelOfRun({ modelUsage: { 'claude-haiku-4-5': { outputTokens: 10 }, 'claude-opus-5-5': { outputTokens: 900 } } }, 'opus'), 'claude-opus-5-5');
  assert.equal(modelOfRun({}, 'claude-opus-5-5'), 'claude-opus-5-5');
});

// protects: a verifier handed another commit's words for a finding, or none where they are kept (#1615, CRAP)
test("#1615 textOf: the reviewer's own words for a kept finding, from its result at the commit it reviewed", () =>
  inCache((dir) => {
    const file = (name, body) => {
      fs.writeFileSync(path.join(dir, name), JSON.stringify(body));
      return path.join(dir, name);
    };
    const kept = [{ text: 'first' }, { text: 'second' }];
    const at = file('at.json', { head: H1, kept });
    const merged = file('merged.json', { merge: H1, kept });
    const other = file('other.json', { head: H2, kept });
    const files = (byHead, latest) => ({ byHead: () => byHead, latest: { sonnet: latest } });
    const x = (over = {}) => ({ id: 'R1S2', bare: 'S2', model: 'Sonnet', kind: 'kept', head: H1, ...over });
    assert.equal(textOf(x(), files(at, other)), 'second');
    assert.equal(textOf(x(), files(other, merged)), 'second', 'the latest result when it is of that commit, by its merge');
    assert.equal(textOf(x(), files(other, other)), '', 'no result of that commit');
    assert.equal(textOf(x({ bare: 'S3' }), files(at, at)), '', 'no kept finding at that place');
    assert.equal(textOf(x({ bare: 'SK1' }), files(at, at)), '', 'a known-issue line');
    assert.equal(textOf(x({ kind: 'dropped' }), files(at, at)), '');
    assert.equal(textOf(x(), files(path.join(dir, 'none.json'), null)), '');
    const entry = entryOf({ ...x(), severity: 'P1', where: 'a.js:1', title: 'the guard', fix: true }, files(at, at), H2);
    assert.equal(entry, `### R1S2 · Sonnet · P1 · \`a.js:1\` · reviewed at 1111111\n\nthe guard\n\nVerified real at 1111111: is it fixed at 2222222, this checkout? Answer fixed or real.\n\nsecond`);
    assert.equal(entryOf({ ...x({ kind: 'known' }), severity: 'P3', where: 'b.js:2', title: 't' }, files(at, at), H2), '### R1S2 · Sonnet · P3 · `b.js:2` · reviewed at 1111111\n\nt');
  }));

// protects: verify-findings' steps, each refused where its input cannot stand, now that main is small (#1615, CRAP)
test('#1615 verify-findings: its arguments, the car read, the checkout, the session, the verdicts and car-report', () => {
  assert.deepEqual(argsOf(['--pr', '12', '--model', 'claude-sonnet-5-5']), { pr: 12, model: 'claude-sonnet-5-5', post: false });
  assert.equal(argsOf(['--pr', '12', '--model', 'opus', '--post']).post, true);
  for (const bad of [['--model', 'opus'], ['--pr', '0', '--model', 'opus'], ['--pr', '12'], ['--pr', '12', '--model', 'two words']]) assert.throws(() => argsOf(bad), /^Error: usage: verify-findings\.mjs/);
  const view = { headRefName: 'fix/1615-review-gate', title: 'x' };
  assert.deepEqual(authorsOfPr(9, view, (car) => (car === 1615 ? [DEV] : [])), [DEV]);
  assert.deepEqual(authorsOfPr(9, { headRefName: 'other', title: 'y (#1615)' }, () => [DEV]), [DEV], 'by the title');
  assert.throws(() => authorsOfPr(9, { headRefName: 'other', title: 'y' }, () => [DEV]), /^Error: PR #9 names no car/);
  assert.throws(() => authorsOfPr(9, view, () => []), /car #1615's authors are not recorded/);
  const git = (at, dirty) => (cmd) => (cmd === 'rev-parse' ? at : dirty);
  assert.equal(assertCheckout(H2, git(H2, '')), undefined);
  assert.throws(() => assertCheckout(H2, git(H1, '')), /this checkout is at 1111111/);
  assert.throws(() => assertCheckout(H2, git(H2, ' M a.js')), /changes not committed/);
  assert.deepEqual(sessionOut({ stdout: '{"result":"ok"}' }), { result: 'ok' });
  assert.throws(() => sessionOut({ stdout: '', error: 'ETIMEDOUT', stderr: 'slow\nmore' }), /no answer \(ETIMEDOUT\): slow$/);
  assert.throws(() => sessionOut({ stdout: 'x', signal: 'SIGTERM', stderr: '' }), /no answer \(SIGTERM\)/);
  assert.throws(() => sessionOut({ stdout: 'x', code: 2, stderr: '' }), /no answer \(exit 2\)/);
  assert.throws(() => sessionOut({ stdout: '{"is_error":true,"result":"limit"}' }), /session failed: limit/);
  const args = sessionArgs('s-1', 'opus');
  assert.deepEqual([args[args.indexOf('--session-id') + 1], args[args.indexOf('--model') + 1], args.includes('--restricted'), args.at(-1)], ['s-1', 'opus', true, 'json']);
  const item = (id, title) => ({ id, head: H1, title, where: 'a.js:1' });
  const said = [];
  const out = { result: '```json\n[{"id":"S1","verdict":"real"},{"id":"S2","verdict":"fixed"},{"id":"S3","verdict":"false"}]\n```' };
  const items = [item('S1', 'a'), { ...item('S2', 'b'), fix: true }, item('S3', 'c')];
  assert.deepEqual(verdictsOf(out, items, [item('S1', 'a'), item('S2', 'b'), item('S3', 'moved')], { say: (l) => said.push(l) }), ['S1=real', 'S2=fixed']);
  assert.deepEqual(said, ['== verify-findings: 1 verdict(s) left out: their id names another finding now\n']);
  assert.deepEqual(verdictsOf(out, items, items, { say: () => assert.fail('nothing left out') }), ['S1=real', 'S2=fixed', 'S3=false']);
  const report = reportArgs({ pr: 7, head: H2, verdicts: ['S1=real'], post: true });
  assert.deepEqual([path.basename(report[0]), ...report.slice(1)], ['car-report.mjs', '--pr', '7', '--at-head', H2, '--verdict', 'S1=real', '--post']);
  assert.equal(reportArgs({ pr: 7, head: H2, verdicts: [], post: false }).includes('--post'), false);
});

// protects: a verdict recorded on code the verifier never read, or on a finding a rebuilt round moved under its id (PR #1608's C1, C2)
test('#1574 the verifier reads the PR head, and a verdict lands only on the finding it judged', () => {
  assert.equal(checkoutRefusal({ head: H2, at: H2, dirty: '' }), null);
  assert.match(String(checkoutRefusal({ head: H2, at: H1, dirty: '' })), /^this checkout is at 1111111, not the PR's head 2222222/);
  assert.match(String(checkoutRefusal({ head: H2, at: H2, dirty: ' M a.js\n?? b.js' })), /changes not committed \(M a\.js\)/);
  const f = (id, title) => ({ id, head: H1, title, where: 'a.js:1' });
  const before = [f('R1S1', 'B'), f('S2', 'C')];
  assert.deepEqual(stillJudged(['R1S1=false:moved', 'S2=real'], before, [f('R1S1', 'A'), f('R2S1', 'B'), f('S2', 'C')]), ['S2=real']);
  assert.deepEqual(stillJudged(['R1S1=false', 'S2=real'], before, before), ['R1S1=false', 'S2=real']);
});
