import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { systemRoot } from '../../lib/system-root.mjs';
import { execution, recordAuthor } from '../../lib/execution-identity.mjs';
import { reviewsDir } from '../../lib/reviewers.mjs';
import { buildCar, postedData } from '../car-report.mjs';
import { matchOf } from '../lib/finding-key.mjs';
import { sameText } from '../lib/scrub.mjs';
import { refuseForeignPost, scrubbedRound } from '../lib/report-rounds.mjs';
import { savedRounds } from '../lib/pr-checkout.mjs';
import { activateCommand, activeMarker, cachedRounds, loadRounds, roundsFile, roundsOrRefuse, saveCache, writeJournal } from '../lib/round-loader.mjs';
import { importOnce, recordRounds, roundsInJournal, roundsWritten } from '../lib/rounds-import.mjs';
import { judgeable } from '../verify-findings.mjs';
import { query, reviewRoundsSql, ROUNDS_ACTIVE } from '../../quality/journal.mjs';
import { record } from '../../quality/record.mjs';
import { checkReviews, reviewsRefusal } from '../../train/queue-reviews.mjs';

process.env.RT_GCP_PROJECT = 'none';
delete process.env.RT_QUALITY_OFF;

const PR = 97;
const [H1, H2, H3] = ['1', '2', '3'].map((c) => c.repeat(40));
const DEV = execution('claude-code', '82cb2feb-6802-4866-aa0e-88954db14d38', 'ad288cbf85721a5fc');
const VERIFIER = execution('claude-code', '5e1f0000-0000-4000-8000-000000000001', null, 'claude-sonnet-5-5');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'round-loader-1597-'));
const NONE = path.join(DIR, 'none.json');
const FILE = () => roundsFile(PR);
const view = (head) => ({ headRefName: 'feat/1597-round-loader', headRefOid: head, title: 'x (#1597)', commits: [H1, H2, H3].map((oid) => ({ oid })) });
const sonnet = (head, kept) => {
  const file = path.join(DIR, `sonnet-${head.slice(0, 1)}.json`);
  fs.writeFileSync(file, JSON.stringify({ kind: 'claude-review', model: 'claude-sonnet-5-5', head, gate: kept.length ? `FAIL (${kept.length} critical finding)` : 'PASS (no findings)', kept, dropped: [], stray: [], changedRead: 1, readable: 1, seconds: 60 }));
  return file;
};
const car = (head, s, verdict = []) => buildCar({ pr: PR, view: view(head), a: { sonnet: s, gemini: NONE, codex: NONE, tests: NONE, verdict, by: VERIFIER }, at: '2026-11-26T10:00:00.000Z', last: 2 });
const post = async (c, at) => {
  saveCache(c.files.rounds, c.rounds);
  fs.writeFileSync(c.files.verdicts, JSON.stringify(c.store));
  assert.equal((await recordRounds(PR, c.rounds, { recordedAt: at, importImpl: async () => null, env: {} })).own.ok, true);
};
const gone = () => fs.rmSync(FILE(), { force: true });
const said = [];
const say = (line) => said.push(line);
const previous = ({ table = false, view: hasView = false } = {}) => async () => ({
  sql: reviewRoundsSql,
  active: ROUNDS_ACTIVE,
  write: async () => assert.fail('no row is written while a prerequisite is missing'),
  ask: async (text) => {
    if (text.includes('.review_rounds_latest`') && !hasView) throw new Error('Not found: Table review_rounds_latest');
    if (text.includes('.review_rounds`') && !table) throw new Error('Not found: Table review_rounds');
    return [];
  },
});
const offline = async () => {
  throw new Error('the journal is unreachable');
};

// protects: the rounds file dropped before the journal is provisioned and its history imported, or an activation inferred from a read
test('before the activation: the rounds file through the loader, the previous schema read, and activation refused while a prerequisite is missing', async () => {
  fs.mkdirSync(reviewsDir(), { recursive: true });
  recordAuthor(1597, DEV);
  const first = car(H1, sonnet(H1, [{ severity: 'P2', title: 'a slow read', where: 'b.js:4', text: 'b.js:4 reads twice' }]));
  saveCache(first.files.rounds, first.rounds);
  const loaded = await loadRounds(PR, { journal: previous() });
  assert.deepEqual([loaded.from, loaded.refusal, loaded.rounds.map((r) => r.head)], ['file', null, [H1]]);
  assert.deepEqual((await loadRounds(PR)).rounds.map((r) => r.head), [H1], 'the real journal before activation: the file still');
  assert.equal(await activateCommand({ journal: previous(), say }), 1);
  assert.match(said.at(-1), /^FAIL {2}review rounds: not activated: the table review_rounds cannot be read \(Not found: Table review_rounds\): run bash quality\/setup\.sh --tables first$/);
  assert.equal(await activateCommand({ journal: previous({ table: true }), say }), 1);
  assert.match(said.at(-1), /the view review_rounds_latest cannot be read .*setup\.sh --views first/);
  assert.equal(await activateCommand({ say }), 1);
  assert.match(said.at(-1), new RegExp(`no import of ${os.hostname()}'s rounds files is recorded: run car-report\\.mjs --import-rounds first`));
  assert.ok(!fs.existsSync(activeMarker()));
  const asked = (text) => query(text, { token: 'sqlite', from: 'write' });
  assert.deepEqual(await asked(reviewRoundsSql().active), [], 'no activation is recorded by a refused one');
});

// protects: a car report that cannot continue, or a verifier or queue that reads another answer, once the rounds file is gone
test('after the activation: the car report continues, the verifier selects, and the queue evaluates from the journal alone', async () => {
  assert.equal((await importOnce({ recordedAt: '2026-11-26T09:00:00.000Z', recordImpl: (tables) => record(tables, { env: {} }), env: {}, warn: () => {} })).done, true);
  assert.equal(await activateCommand({ say, now: new Date('2026-11-26T09:30:00.000Z') }), 0);
  assert.match(said.at(-1), /^OK {2}review rounds: the journal is their authority from 2026-11-26T09:30:00\.000Z/);
  gone();

  await roundsOrRefuse(PR);
  const second = car(H2, sonnet(H2, [{ severity: 'P1', title: 'the guard is gone', where: 'a.js:1', text: 'a.js:1 lost its guard' }]), ['S1=real:a.js:1 has no guard']);
  assert.deepEqual(second.rounds.map((r) => r.head), [H1, H2], 'round 1 from the journal, round 2 continued from it');
  await post(second, '2026-11-26T10:00:00.000Z');
  gone();

  const items = await judgeable({ pr: PR, view: view(H3), authors: [DEV], last: 2 });
  assert.deepEqual(items.map((x) => [x.id, Boolean(x.fix)]), [['R1S1', false], ['R2S1', true]], "round 1's unjudged finding, and the last round's real P1 to verify fixed at the head");
  gone();

  const queue = (head) => checkReviews({ pr: PR, head, lastRound: () => 2, evidence: async () => null });
  await assert.rejects(queue(H3), (e) => e.step === 'start' && /a finding waits for its verdict: R1S1/.test(e.message) && e.message === reviewsRefusal({ pr: PR, head: H3, rounds: second.rounds, lastRound: () => 2, write: () => {} }));
  assert.ok(!fs.existsSync(FILE()), 'the queue keeps no cache');

  await roundsOrRefuse(PR);
  await post(car(H3, NONE, ['R1S1=false:b.js reads once', 'R2S1=fixed:a.js:1 checks the guard']), '2026-11-26T11:00:00.000Z');
  gone();
  await assert.doesNotReject(queue(H3));

  const back = await loadRounds(PR, { keep: false });
  const fixed = back.rounds[1].findings[0];
  assert.deepEqual([back.from, fixed.verdict, fixed.by.id, fixed.focus, fixed.fixed.head, fixed.fixed.by.id], ['journal', 'real', VERIFIER.id, 'general', H3, VERIFIER.id], 'the verifier, the fix evidence at its head and the focus read back');
});

// protects: a journal that cannot answer after the activation, read past by falling back to a stale rounds file
test('after the activation: an unreadable journal or history refuses the review start and the queue, never falling back to the file', async () => {
  saveCache(FILE(), [{ head: H1, sonnet: { ran: true, gate: 'PASS' } }]);
  const failing = await loadRounds(PR, { journal: offline });
  assert.deepEqual([failing.rounds, failing.from], [null, 'journal']);
  assert.match(failing.refusal, /^PR #97's review rounds: the journal is their authority since its activation .*it could not be read \(the journal is unreachable\): rounds-97\.json is not read in its place \(#1597\)$/);
  await assert.rejects(savedRounds(PR, reviewsDir(), { journal: offline }), /rounds-97\.json is not read in its place/, "refuseBeyondLadder's reader");
  await assert.rejects(checkReviews({ pr: PR, head: H3, lastRound: () => 2, evidence: async () => assert.fail('the loader refuses first'), load: (pr, o) => loadRounds(pr, { ...o, journal: offline }) }), (e) => e.step === 'start' && /not read in its place/.test(e.message));
  const notHere = async () => ({ ...(await writeJournal()), importHere: async () => ({ done: false }) });
  assert.match((await loadRounds(PR, { journal: notHere })).refusal, /this host's rounds files are not imported, so their history is not established/);
  const empty = async () => ({ ...(await writeJournal()), ask: async () => [], write: async () => ({ ok: false }) });
  assert.match((await loadRounds(PR, { journal: empty })).refusal, /it lacks 1 round of rounds-97\.json \(1111111\), which could not be written to it \(its rows were not written\): rounds-97\.json is not read in its place/);
  assert.equal(cachedRounds(PR).length, 1, 'the cache is never emptied by a journal that holds none');
  const half = async () => ({ ...(await writeJournal()), ask: async (text) => (text.includes('ROW_NUMBER') ? [{ pr: PR, round: 2, rounds: 2, head: H2, body: '{}', recorded_ms: 1 }] : [{ value: 'box' }]) });
  assert.match((await loadRounds(PR, { journal: half })).refusal, /its newest write of them has a round missing/);
});

// protects: another host's activation reading this host's unimported rounds as none, or its report undoing the journal's rounds and verdicts
test("a second host: its own files imported before the journal answers, and its report keeps the journal's round, verdicts and changes", async () => {
  const OTHER = 98;
  const journalRounds = (await loadRounds(PR, { keep: false })).rounds;
  saveCache(roundsFile(OTHER), journalRounds);
  const hostB = async () => ({ ...(await writeJournal()), importHere: () => importOnce({ host: 'host-b', recordedAt: '2026-11-26T12:00:00.000Z', recordImpl: (tables) => record(tables, { env: {} }), env: {}, warn: () => {} }) });
  const b = await loadRounds(OTHER, { journal: hostB, keep: false });
  assert.deepEqual([b.from, b.refusal, b.rounds.map((r) => r.head)], ['journal', null, journalRounds.map((r) => r.head)], "host B's file went in first");

  gone();
  await roundsOrRefuse(PR);
  fs.writeFileSync(path.join(reviewsDir(), `verdicts-${PR}.json`), JSON.stringify({ R1S1: { verdict: 'real', note: 'an older verdict here', head: H1, title: 'a slow read', where: 'b.js:4', severity: 'P2' } }));
  const again = car(H2, NONE);
  assert.deepEqual(again.rounds.map((r) => r.head), [H1, H2], "the head's saved round stays when its results are not on this host");
  assert.deepEqual([again.rounds[0].findings[0].verdict, again.store.R1S1.verdict], ['false', 'false'], "the journal's verdict, never this host's older one");

  const kept = [];
  const recordImpl = async (pr, rounds) => (kept.push([pr, rounds.length]), { own: { ok: true } });
  const changed = { changed: true, rounds: again.rounds };
  await roundsInJournal(PR, changed, { post: false, from: 'journal', recordImpl });
  for (const o of [{ post: true, from: 'journal' }, { post: false, from: 'file' }]) await roundsInJournal(PR, changed, { ...o, recordImpl });
  await roundsInJournal(PR, { ...changed, changed: false }, { post: false, from: 'journal', recordImpl });
  assert.deepEqual(kept, [[PR, 2]], 'an unposted change after the activation alone');
  await assert.rejects(roundsInJournal(PR, changed, { post: false, from: 'journal', recordImpl: async () => ({ own: { ok: false } }) }), /changed rounds were not written to the journal, their authority/);
  assert.throws(() => refuseForeignPost(PR, again, H2, true), /round at 2222222 is saved, but its reviewers' results are not on this host/);
  assert.doesNotThrow(() => refuseForeignPost(PR, again, H2, false));
  const src = fs.readFileSync(path.join(systemRoot(), 'cloud-reviewer/car-report.mjs'), 'utf8');
  assert.match(src, /await roundsInJournal\(pr, car, \{ post: a\.post, from: loaded\.from, recovered: recovered\.length > 0(?:, carIssue)? \}\);/);
  assert.match(src, /refuseForeignPost\(pr, car, view\.headRefOid, a\.post\);\n {2}if \(car\.ranNow/);
});

const ROUND_READS = [
  [/rounds-(?:\$\{|\(|\\d|\d)/, 'names the rounds file'],
  [/files\.rounds/, 'reads files.rounds'],
  [/(?:readJson|readFileSync|JSON\.parse)\([^)]*\brounds/i, 'reads a rounds path'],
];
const roundReads = (line) => ROUND_READS.filter(([re]) => re.test(line) && !/\bsaveCache\([^)]*files\.rounds/.test(line)).map(([, what]) => what);

// protects: a reader that opens rounds-<pr>.json itself, by its name or through a path such as car.files.rounds, instead of the loader
test('every reader of rounds goes through the loader: no other file names the rounds file or reads car.files.rounds', () => {
  const samples = ['const saved = readJson(car.files.rounds) ?? [];', 'const f = past.files.rounds;', "fs.readFileSync(path.join(dir, `rounds-${pr}.json`), 'utf8')"];
  assert.deepEqual(samples.map(roundReads), [['reads files.rounds', 'reads a rounds path'], ['reads files.rounds'], ['names the rounds file', 'reads a rounds path']]);
  assert.deepEqual(roundReads('  if (car.changed) saveCache(car.files.rounds, car.rounds);'), [], 'a write of the cache');
  const root = systemRoot();
  const skip = /(^|\/)(node_modules|test|fixtures)(\/|$)/;
  const files = fs.readdirSync(root, { recursive: true }).map(String).filter((f) => f.endsWith('.mjs') && !skip.test(f) && f !== path.join('cloud-reviewer', 'lib', 'round-loader.mjs'));
  const theImport = (file, line) => file === path.join('cloud-reviewer', 'lib', 'report-rounds.mjs') && line.startsWith('const ROUNDS_FILE = ');
  const hits = files.flatMap((file) => fs.readFileSync(path.join(root, file), 'utf8').split('\n').flatMap((line, i) => (theImport(file, line) ? [] : roundReads(line).map((what) => `${file}:${i + 1} ${what}`))));
  assert.deepEqual(hits, [], "no reader but the loader, and the import of the files it runs (#1593's importRounds)");
  const src = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  assert.match(src('cloud-reviewer/car-report.mjs'), /await roundsOrRefuse\(pr\);\n {2}const recovered = saveEarlierRounds\(/);
  assert.match(src('cloud-reviewer/verify-findings.mjs'), /const items = await judgeable\(car\);/);
  assert.match(src('cloud-reviewer/known-issue.mjs'), /await roundsOrRefuse\(pr, \{ keep: false \}\);\n.*fileItems\(\{[^\n]*rounds: rounds \?\? \[\] \}\)/);
  assert.match(src('cloud-reviewer/lib/pr-checkout.mjs'), /await roundsOrRefuse\(pr, \{ dir, keep: false, \.\.\.o \}\)[\s\S]*rounds: decideSavedFile\(await savedRounds\(pr, dir\), file\)/);
  assert.match(src('train/queue-reviews.mjs'), /const loaded = await load\(o\.pr, /);
  assert.match(src('quality/backfill-reviews.mjs'), /const \{ refusal \} = await loadRounds\(pr\);/);
});

const reviewed = (key, pr, head, kept) => {
  const file = path.join(DIR, `${key}-${pr}-${head.slice(0, 1)}.json`);
  const gate = kept.length ? `FAIL (${kept.length} critical finding)` : 'PASS (no findings)';
  const own = key === 'codex' ? { kind: 'codex-review', merge: head } : { kind: 'claude-review', model: 'claude-sonnet-5-5', costUsd: 4 };
  fs.writeFileSync(file, JSON.stringify({ ...own, head, gate, kept, dropped: [], stray: [], changedRead: 1, readable: 1, seconds: 60 }));
  return file;
};
const build = (pr, head, a, verdict = []) => buildCar({ pr, view: view(head), a: { sonnet: NONE, gemini: NONE, codex: NONE, tests: NONE, by: VERIFIER, ...a, verdict }, at: '2026-11-26T13:00:00.000Z', last: 2 });
const keep = (c) => {
  saveCache(c.files.rounds, c.rounds);
  fs.writeFileSync(c.files.verdicts, JSON.stringify(c.store));
  return c;
};
const journaled = async (pr, rounds, at) => assert.equal((await recordRounds(pr, rounds, { recordedAt: at, importImpl: async () => null, env: {} })).own.ok, true);

// protects: a host holding one reviewer's result rebuilding the head's saved round from it alone, the other's P1 and cost erased (#1719, Codex's C3)
test("#1719 C3: a host holding Codex's result alone keeps the journal's Sonnet review of the head, its real P1 and its cost", async () => {
  const pr = 91;
  const s = reviewed('sonnet', pr, H1, [{ severity: 'P1', title: 'the guard is gone', where: 'a.js:1' }]);
  const c = reviewed('codex', pr, H1, [{ severity: 'P2', title: 'a slow read', where: 'b.js:40' }]);
  await journaled(pr, keep(build(pr, H1, { sonnet: s, codex: c }, ['S1=real:a.js:1 has no guard'])).rounds, '2026-11-26T13:00:00.000Z');
  fs.rmSync(roundsFile(pr), { force: true });
  await roundsOrRefuse(pr);
  const here = build(pr, H1, { codex: c });
  const round = here.rounds.find((r) => r.head === H1);
  assert.deepEqual([round.sonnet.ran, round.sonnet.costUsd, round.sonnet.realCritical, round.codex.ran], [true, 4, 1, true]);
  assert.deepEqual(round.findings.map((f) => [f.id, f.verdict]).sort(), [['C1', 'pending'], ['S1', 'real']]);
  assert.throws(() => build(pr, H1, { codex: c }, ['S1=false']), /there is no S1 in this car's report/, "a verdict for the absent reviewer's finding is given where its result is");
  // protects: the posted totals leaving out the absent reviewer's cost, so the train report undercounts it (#1722's R1C1)
  assert.deepEqual([postedData(here.body).totals.sonnet.costUsd, postedData(here.body).totals.sonnet.real], [4, 1]);
  // protects: [1828-025e24] the heading losing its round and the table reading the absent reviewer as "did not run", while the totals count it (#1722's SK1)
  assert.match(here.body, /^### Car report: PR #91 · round 1 \/ 2 · `1111111`$/m);
  assert.match(here.body, /^\| gate \| ` FAIL \(1 critical finding\) ` \| ` FAIL \(1 critical finding\) ` \|/m);
  assert.match(here.body, /^\| verified real \| \*\*1\*\* \| \*\*0\*\* \|/m);
  assert.match(here.body, /^\| cost \| \$4\.00 \(subscription\) \|/m);
  assert.equal(postedData(here.body).sonnet.ran, false, "the posted data stays this host's, so the saved round keeps the absent reviewer's findings");
});

// protects: a round saveEarlierRounds recovered after the activation kept in the cache alone, so every later load refuses the PR (#1719, Codex's C5)
test("#1719 C5: with an empty journal, a round recovered from this host's results is written to the journal before the verifier reads it", async () => {
  const pr = 92;
  const dir = path.join(reviewsDir(), `sonnet-${pr}`, `pr-${pr}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(reviewed('sonnet', pr, H1, [{ severity: 'P2', title: 'a slow read', where: 'b.js:4' }]), path.join(dir, 'result.json'));
  assert.deepEqual((await loadRounds(pr, { keep: false })).rounds, [], 'the journal holds no round of this PR');
  const written = [];
  const recordImpl = async (n, rounds) => (written.push([n, rounds.map((r) => r.head)]), recordRounds(n, rounds, { importImpl: async () => null, env: {} }));
  const items = await judgeable({ pr, view: view(H2), authors: [DEV], last: 2 }, roundsOrRefuse, recordImpl);
  assert.deepEqual([written, items.map((x) => x.id)], [[[pr, [H1]]], ['R1S1']]);
  const again = await loadRounds(pr, { keep: false });
  assert.deepEqual([again.refusal, again.rounds.map((r) => r.head)], [null, [H1]], 'the next load reads the recovered round, never refuses');
  fs.rmSync(roundsFile(pr), { force: true });
  await assert.rejects(judgeable({ pr, view: view(H2), authors: [DEV], last: 2 }, async () => ({ from: 'journal' }), async () => ({ own: { ok: false } })), /PR #92's changed rounds were not written to the journal, their authority/);
});

// protects: a posted report whose rounds write failed going out, the next load then reading the journal's older rounds as the truth (#1719, Claude's L3)
test('#1719 L3: a post is refused when the journal is the authority and its rounds write failed', () => {
  for (const failed of [{ own: { ok: false } }, null]) assert.throws(() => roundsWritten(93, failed, { from: 'journal', rounds: [{ head: H1 }] }), /^Error: PR #93's rounds were not written to the journal, their authority: nothing posted; run the report again \(#1719\)$/);
  assert.doesNotThrow(() => roundsWritten(93, { own: { ok: true } }, { from: 'journal', rounds: [{ head: H1 }] }));
  assert.doesNotThrow(() => roundsWritten(93, { own: { ok: false } }, { from: 'file', rounds: [{ head: H1 }] }), 'before the activation the file is the authority');
  assert.doesNotThrow(() => roundsWritten(93, null, { from: 'journal', rounds: [] }), 'no round, nothing to write');
  const src = fs.readFileSync(path.join(systemRoot(), 'cloud-reviewer/car-report.mjs'), 'utf8');
  assert.match(src, /= await recordedBody\(pr, car, view\.headRefOid(?:, \{ carIssue[^\n]* \})?\);\n {4}roundsWritten\(pr, recorded\.rounds, \{ from: loaded\.from, rounds: car\.rounds \}\);\n(?:.*\n){0,3} {4}postReport\(pr, body, codeHost\);/, 'before the comment');
});

// protects: the journal's scrubbed copy standing for this host's raw round, so a repeated finding takes a new key and an older verdict wins (#1719, Claude's L2, Codex's C1)
test("#1719 L2: a finding naming a commit SHA and a mixed-case path keeps its raw text, its key and the journal's verdict", async () => {
  const pr = 94;
  const where = 'apps/web/src/features/OAuth2Callback/index.tsx:12';
  const finding = { severity: 'P1', title: 'the guard added in 0123456789abcdef0123456789abcdef01234567 is gone', where };
  const s1 = reviewed('sonnet', pr, H1, [finding]);
  const mine = keep(build(pr, H1, { sonnet: s1 }, ['S1=false:an older verdict here']));
  assert.equal(scrubbedRound(mine.rounds[0]).findings[0].where, '[redacted].tsx:12', 'the journal keeps it scrubbed');
  await journaled(pr, mine.rounds, '2026-11-26T13:00:00.000Z');
  await roundsOrRefuse(pr);
  assert.deepEqual([cachedRounds(pr)[0].findings[0].where, cachedRounds(pr)[0].findings[0].title], [where, finding.title], "this host's raw copy, where it scrubs to the journal's");

  const theirs = mine.rounds.map((r) => ({ ...r, findings: r.findings.map((f) => ({ ...f, verdict: 'real', note: 'the guard is gone', by: VERIFIER })) }));
  await journaled(pr, theirs, '2026-11-26T14:00:00.000Z');
  await roundsOrRefuse(pr);
  assert.equal(cachedRounds(pr)[0].findings[0].where, '[redacted].tsx:12', "another host's newer write: only the journal's copy is here");
  const atHead = build(pr, H1, { sonnet: s1 });
  assert.deepEqual([atHead.rounds[0].findings[0].verdict, atHead.store.S1.verdict, atHead.rounds[0].findings[0].key], ['real', 'real', mine.rounds[0].findings[0].key], "the journal's verdict, never this host's older one");
  const next = build(pr, H2, { sonnet: reviewed('sonnet', pr, H2, [finding]) });
  assert.equal(next.rounds[1].findings[0].key, mine.rounds[0].findings[0].key, 'the repeated finding takes its first key');

  // protects: an author's verdict replacing the verifier's where only the journal's scrubbed copy holds it (#1722's R1C3)
  fs.rmSync(atHead.files.verdicts);
  assert.throws(() => build(pr, H1, { sonnet: s1, by: DEV }, ['S1=false']), /S1: judged by a session that did not write the car, and this session could be its author/);
  // protects: two raw files whose paths merely scrub alike read as one finding (#1722's R1S1)
  const a = { where: 'packages/api/src/routes/v2/UserController.ts:40', title: 'missing auth check on the route' };
  const b = { ...a, where: 'packages/api/src/routes/v2/OrderController.ts:42' };
  assert.deepEqual([sameText(a.where, b.where), matchOf(a, b), matchOf(a, { ...a, where: '[redacted].ts:40' })], [false, 'apart', 'same']);
});

// protects: this host's older verdict for a late finding undoing the journal's, the late findings never walked into the store (#1719, Codex's C4)
test("#1719 C4: a late finding's verdict and fix in the journal win over this host's older verdict", async () => {
  const pr = 95;
  fs.writeFileSync(path.join(reviewsDir(), `gemini-${pr}-${H1}.json`), JSON.stringify({ head: H1, gate: 'FAIL (1 critical finding)', kept: [{ severity: 'P1', title: 'the rate is unchecked', where: 'b.js:9' }], dropped: [], stray: [], changedRead: 1, readable: 1 }));
  const [s1, s2] = [H1, H2].map((h) => reviewed('sonnet', pr, h, []));
  keep(build(pr, H1, { sonnet: s1 }));
  const older = keep(build(pr, H2, { sonnet: s2 }, ['R1G1=false:an older verdict here']));
  assert.equal(older.rounds[0].lateFindings[0].verdict, 'false');
  const fixed = { head: H2, at: '2026-11-26T14:00:00.000Z', note: 'b.js:9 checks the rate', by: VERIFIER };
  const theirs = older.rounds.map((r, i) => (i ? r : { ...r, lateFindings: r.lateFindings.map((f) => ({ ...f, verdict: 'real', note: 'b.js:9 reads the rate unchecked', by: VERIFIER, fixed })) }));
  await journaled(pr, theirs, '2026-11-26T14:00:00.000Z');
  await roundsOrRefuse(pr);
  const now = build(pr, H2, { sonnet: s2 });
  const late = now.rounds[0].lateFindings[0];
  assert.deepEqual([late.verdict, late.note, late.fixed?.head, now.store.R1G1.verdict, now.store.R1G1.fixed?.head], ['real', 'b.js:9 reads the rate unchecked', H2, 'real', H2]);
  // protects: a host with no verdict store of its own marking the journal's late verdict pending again (#1722's R1C2)
  fs.rmSync(now.files.verdicts);
  const bare = build(pr, H2, { sonnet: s2 }).rounds[0];
  assert.deepEqual([bare.lateFindings[0].verdict, bare.lateFindings[0].fixed?.head, bare.gemini.real], ['real', H2, 1]);
});
