import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { execution, recordAuthor } from '../../lib/execution-identity.mjs';
import { stateDir } from '../../lib/files.mjs';
import { openDatabase } from '../../lib/sqlite.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { reviewRoundsSql, ROUNDS_ACTIVE } from '../../quality/journal.mjs';
import { readyJournal } from '../../quality/sqlite-journal.mjs';
import { buildCar, recordCar } from '../../cloud-reviewer/car-report.mjs';
import { blockersOf, reviewsHold } from '../../cloud-reviewer/lib/ladder.mjs';
import { evidenceOf } from '../../cloud-reviewer/lib/report-evidence.mjs';
import { activateCommand, loadRounds, roundsFile, roundsOrRefuse, saveCache } from '../../cloud-reviewer/lib/round-loader.mjs';
import { importOnce, recordRounds } from '../../cloud-reviewer/lib/rounds-import.mjs';
import { inDir, repo, shIn } from '../../cloud-reviewer/test/fixtures/queue-car.mjs';
import { main as gate } from '../../train/gate-plan.mjs';
import { ingestInputs, latestSql, readRoad, STATE_FILE } from '../../train/ingest.mjs';
import { admit, trainInputs } from '../../train/lease.mjs';
import { checkGo, goInputsSync, goVerdict, refreshCommand, stationOf } from '../../train/plan-digest.mjs';
import { evidenceRefusal } from '../../train/queue-evidence.mjs';
import { checkReviews } from '../../train/queue-reviews.mjs';
import { liveSh, releaseCar } from '../../train/release-queue.mjs';
import { signal } from '../../train/signal.mjs';
import { oneSide } from './fixtures/product.mjs';
import { host, LEASE_STORES, previousJournal, previousStation } from './fixtures/one-source-smoke.mjs';

process.env.RT_GCP_PROJECT = 'none';
delete process.env.RT_QUALITY_OFF;

const TRAIN = 9595;
const CARS = [9581, 9584, 9593, 9597];
const [A, B, C, D] = CARS;
const PR = 9713;
const BRANCH = `feat/${B}-one-source`;
const TRAIN_BRANCH = 'train/0.9.95';
const T = (/** @type {string} */ hm) => `2026-11-26T${hm}:00Z`;
const INHERITED = Object.freeze({ developerEffort: 'high', reviewEffort: 'high', reviewers: ['sonnet', 'codex'], runsAlone: false, reviewRounds: 2, developerModel: 'claude-opus-5-5', conductorModel: 'claude-opus-5-5' });
const BODIES = { [A]: '', [B]: '**Developer effort:** xhigh', [C]: '', [D]: '' };
const DEV = execution('claude-code', '16010000-0000-4000-8000-00000000d0e1', 'a1601dev');
const VERIFIER = execution('claude-code', '16010000-0000-4000-8000-0000000000f1', null, 'claude-sonnet-5-5');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'one-source-1601-'));
after(() => fs.rmSync(DIR, { recursive: true, force: true }));
const journal = previousJournal(path.join(DIR, 'journal'));
const ask = async (/** @type {any} */ sql) => journal.ask(sql);
const MARK = path.join(DIR, 'review-rounds-active.json');
const NONE = path.join(DIR, 'none.json');

/** @param {{ ticked?: boolean, touches?: string }} [o] */
const plan = ({ ticked = true, touches = '`src/car.js`' } = {}) =>
  ['**Kind:** standard', '**Version:** 0.9.95.', '**State:** draft.', '', "## Before the start: Owner's go", '', `- [${ticked ? 'x' : ' '}] **Models** as below.`, '- [x] **Lanes: 2**, two at once.', '', '## The train', '', '| # | car | depends on | touches |', '|---|---|---|---|',
    `| 1 | #${A}: its dependency | — | \`train/a.mjs\` |`, `| 2 | #${B}: the reviewed car | #${A} | ${touches} |`, `| 3 | #${C}: a racer | — | \`c.mjs\` |`, `| 4 | #${D}: the other racer | — | \`d.mjs\` |`].join('\n');
const edit = (/** @type {number} */ n, /** @type {string} */ at, /** @type {string} */ by, /** @type {string} */ body) => ({ id: `UCE_${n}`, at, by, body });
const R0 = edit(0, T('08:00'), 'owner', plan({ ticked: false }));
const R1 = edit(1, T('09:00'), 'owner', plan());

const STATION = path.join(DIR, 'station');
fs.mkdirSync(STATION);
const CONFIG = path.join(STATION, 'go-config.json');
fs.writeFileSync(CONFIG, JSON.stringify({ from: T('08:00'), value: JSON.stringify(INHERITED) }));
const latest = async (/** @type {number[]} */ trains) => journal.ask(latestSql(trains));
const inputs = () => trainInputs(TRAIN, { ask });

/** @param {ReturnType<typeof edit>[]} edits newest first @param {string} at */
async function tick(edits, at) {
  const g = host({ train: TRAIN, cars: CARS, bodies: BODIES, edits });
  const stamp = path.join(STATION, 'train-inputs.read');
  const since = fs.existsSync(stamp) ? Date.parse(fs.readFileSync(stamp, 'utf8')) - 30 * 60_000 : null;
  const read = (/** @type {any} */ kept) => readRoad({ gh: g.gh, board: 'PVT_test', kept, go: { since, configFile: CONFIG, nowMs: Date.parse(at), recorded: latest }, token: () => 't', closeOutsImpl: () => new Map(), trainImpl: () => /** @type {any} */ (g.issue), inheritedImpl: () => INHERITED });
  const write = async (/** @type {any[]} */ rows) => {
    const r = await journal.record({ train_inputs: rows });
    if (!r.ok) throw new Error(r.error);
  };
  await ingestInputs({ read, file: path.join(STATION, STATE_FILE), write, latest, now: () => new Date(at) });
  return inputs();
}

const car = repo();
car.g('checkout', '-qb', TRAIN_BRANCH);
car.g('push', '-q', 'origin', TRAIN_BRANCH);
car.g('checkout', '-qb', BRANCH);
car.w(`changelog.d/${B}.md`, `${oneSide() ? '**Change:** feature\n\n' : ''}- **One Source.** The smoke walks it (#${B}).\n`);
const HEADS = ['export const email = (user) => user.email.trim();\n', 'export const email = (user) => user.email.trim();\nexport const log = (s) => console.log(s.token);\n', 'export const email = (user) => user?.email?.trim();\nexport const log = (s) => console.log(s.id);\n'].map((code, i) => {
  car.w('src/car.js', code);
  car.g('add', '-A');
  car.g('commit', '-qm', `car ${i + 1}`);
  return car.g('rev-parse', 'HEAD').trim();
});
const [H1, H2, H3] = HEADS;
after(() => fs.rmSync(car.dir, { recursive: true, force: true }));

const P1 = { severity: 'P1', title: 'Missing null check before reading user.email', where: 'src/car.js:1', text: 'src/car.js:1 reads user.email unguarded' };
const LOGGED = { severity: 'P1', title: 'The session token is written to the log', where: 'src/car.js:2', text: 'src/car.js:2 logs s.token' };
let files = 0;
/** @param {string} head @param {string} model @param {object[]} kept */
const review = (head, model, kept) => {
  const file = path.join(DIR, `review-${(files += 1)}.json`);
  fs.writeFileSync(file, JSON.stringify({ kind: 'claude-review', model, head, gate: kept.length ? `FAIL (${kept.length} critical finding)` : 'PASS (no findings)', kept, dropped: [], stray: [], changedRead: 1, readable: 1, seconds: 60 }));
  return file;
};
let minute = 0;
/** @param {string} head @param {{ sonnet?: string, codex?: string, verdict?: string[], by?: object }} [o] */
const report = (head, { sonnet = NONE, codex = NONE, verdict = [], by = VERIFIER } = {}) =>
  buildCar({ pr: PR, view: { headRefName: BRANCH, headRefOid: head, title: `One Source (#${B})`, commits: HEADS.map((oid) => ({ oid })) }, a: { sonnet, codex, gemini: NONE, tests: NONE, verdict, by }, at: `2026-11-26T11:${String((minute += 1)).padStart(2, '0')}:00.000Z`, last: 2 });
const imported = (/** @type {object} */ o = {}) => importOnce({ ...o, queryImpl: ask, recordImpl: journal.record, token: () => 'sqlite', env: {}, warn: () => {} });
/** @param {any} c */
const post = (c) => {
  saveCache(c.files.rounds, c.rounds);
  fs.writeFileSync(c.files.verdicts, JSON.stringify(c.store));
  return recordCar(PR, c, { recordImpl: journal.record, roundsImpl: (pr, rounds, o) => recordRounds(pr, rounds, { ...o, recordImpl: journal.record, importImpl: imported, env: {} }), syncImpl: async () => null });
};
const rounds = async () => /** @type {any} */ (journal.ask(reviewRoundsSql([PR]).rounds));
const J = async () => ({ ask, sql: reviewRoundsSql, active: ROUNDS_ACTIVE, write: journal.record, importHere: () => imported() });
const load = (/** @type {number} */ pr, /** @type {object} */ o = {}) => loadRounds(pr, { ...o, journal: J, marker: MARK });
const gone = () => fs.rmSync(roundsFile(PR), { force: true });

// protects: a go the journal never holds, or one approving a plan without the touches and settings #1596 records
test("the go (#1592, #1596): the owner's last tick is a grant with its author, its edit and the digest of the plan's full inputs", async () => {
  const rows = await tick([R1, R0], T('09:10'));
  assert.equal(rows.get('go_edit'), 'UCE_1', '#1592: the edit that ticked the last box');
  assert.match(String(rows.get('go_grant:UCE_1')), /^digest [0-9a-f]{16} at 2026-11-26T09:00:00Z by owner$/, '#1592: its digest, time and author');
  const approved = JSON.parse(String(rows.get('go_plan:UCE_1')));
  const covered = ['plan:cars', `plan:${B}:depends`, `plan:${B}:touches`, `effective:${B}:developer_effort`, `effective:${B}:reviewers`, 'lanes'].map((k) => approved[k]);
  assert.deepEqual(covered, [CARS.join(' '), String(A), 'src/car.js', 'xhigh', 'sonnet, codex', '2'], "#1596: the plan's full inputs, the car's own settings line among them");
  assert.equal(goVerdict(rows, { train: TRAIN }).ok, true, '#1592: the plan unmoved since the go');
});

// protects: a train started on a go the journal does not hold
test('the signal (#1592) reads the go the journal recorded and names who gave it; a train with none is red', () => {
  const t = { number: TRAIN, title: 'Autopilot train: Smoke 0.9.95', body: plan(), state: 'ready', version: '0.9.95', kind: 'standard', cars: [], shortName: 'Smoke' };
  const grant = (/** @type {number} */ n) => goInputsSync(n, { read: (sql) => /** @type {any} */ (journal.ask(sql)) });
  assert.match(signal({ trains: [t], grant }).line, /may start \(the owner's go, given by @owner at 2026-11-26T09:00:00Z, and all six conditions hold\)$/, '#1592');
  const none = signal({ trains: [{ ...t, number: TRAIN + 4 }], grant }).conditions.find((c) => c.id === 'G');
  assert.match(String(none?.text), /not in the journal yet/, '#1592: no grant row, no start');
});

let clock = Date.parse(T('10:00'));
/** @param {number} n @param {string} stage */
const move = async (n, stage) => {
  const ts = new Date((clock += 60_000)).toISOString();
  assert.equal((await journal.record({ car_events: [{ event_id: `${n}:${stage}:${ts}`, recorded_at: ts, source: 'smoke', ts, stage, detail: `#${n}` }] })).ok, true);
};

for (const [name, open] of LEASE_STORES) {
  // protects: a car started before its dependency is Done, or two gates taking the train's last lane at once
  test(`the gate (#1581) on ${name}: a dependency not Done waits, Done goes; two requests for the last lane admit exactly one`, async () => {
    const { store, done } = await open();
    try {
      const plan = async (/** @type {number} */ n, /** @type {string} */ lane) => {
        /** @type {string[]} */
        const out = [];
        const code = await gate(['--train', String(TRAIN), '--car', String(n), '--lane', lane], { ask, store, out: (l) => out.push(l) });
        return [code, out.at(-1)];
      };
      await move(A, 'status_in_progress');
      assert.deepEqual(await plan(B, '1'), [2, `WAIT: depends on: car #${B} waits for #${A} (In Progress); run the gate again once it is Done`], '#1581: the dependency read from the journal');
      await move(A, 'status_done');
      assert.deepEqual(await plan(B, '1'), [0, 'cap: 2'], "#1581: Done lets it on, the cap the journal's lanes input");
      const take = (/** @type {number} */ n, /** @type {string} */ lane) => admit({ store, lane, train: TRAIN, car: n, cap: 2, ttlMs: 60 * 60_000, holder: 'smoke' });
      assert.equal((await take(B, '1')).outcome, 'taken');
      assert.deepEqual(await plan(C, '2'), [0, 'cap: 2']);
      const race = await Promise.all([take(C, '2'), take(D, '3')]);
      assert.deepEqual(race.map((r) => r.outcome).sort(), ['full', 'taken'], '#1581: one admission, counted from the leases');
      const [lost, lane] = race[0].outcome === 'full' ? [C, '2'] : [D, '3'];
      assert.match(String((await plan(lost, lane))[1]), new RegExp(`^WAIT: lanes: train #${TRAIN}'s cap of 2 lanes is full \\(lane 1: car #${B}, lane \\d: car #\\d+\\)`), '#1581: the loser waits');
    } finally {
      done();
    }
  });
}

// protects: a journal before setup.sh --tables losing a car's findings, or the rounds' authority moved before the table, view and history are there
test('the schemas before activation (#1584, #1593, #1597): findings land without finding_key, the rounds file is read, and activation waits for the table, the view and the import', async () => {
  recordAuthor(B, DEV);
  const first = report(H1, { sonnet: review(H1, 'claude-sonnet-5-5', [P1]), codex: review(H1, 'gpt-5.5-codex', [{ ...P1, where: 'src/car.js:2' }]) });
  const posted = await post(first);
  assert.equal(posted.written.ok, true, '#1584: the findings written on the previous schema');
  assert.ok(!journal.columns('findings').includes('finding_key'));
  assert.deepEqual(journal.ask(`SELECT finding_id FROM findings WHERE pr = ${PR} ORDER BY finding_id`).map((r) => r.finding_id), ['C1', 'S1'], '#1584: without the key');
  assert.equal(posted.rounds.own.ok, false, '#1593: no review_rounds table yet');
  const before = await load(PR);
  assert.deepEqual([before.from, before.rounds?.map((r) => r.head)], ['file', [H1]], '#1597: before the activation, the file');
  await assert.rejects(checkReviews({ pr: PR, head: H1, lastRound: () => 2, load, evidence: async () => null }), /a finding waits for its verdict: R1S1, R1C1/, "#1597: the queue reads the file's rounds");

  /** @type {string[]} */
  const said = [];
  const activate = () => activateCommand({ journal: J, marker: MARK, say: (l) => said.push(l), now: new Date(T('11:00')) });
  for (const [step, refusal] of /** @type {[() => void, RegExp][]} */ ([
    [journal.tables, /the table review_rounds cannot be read .*: run bash quality\/setup\.sh --tables first$/],
    [journal.views, /the view review_rounds_latest cannot be read .*: run bash quality\/setup\.sh --views first$/],
    [() => imported({ always: true }), /no import of \S+'s rounds files is recorded: run car-report\.mjs --import-rounds first$/],
  ])) {
    assert.equal(await activate(), 1, '#1597: refused');
    assert.match(String(said.at(-1)), refusal, '#1597');
    assert.ok(!fs.existsSync(MARK), '#1597: no activation on a refusal');
    await step();
  }
  assert.equal(await activate(), 0, '#1597: activated once all three are there');
  assert.match(String(said.at(-1)), /^OK {2}review rounds: the journal is their authority from 2026-11-26T11:00:00\.000Z/);
  assert.deepEqual((await rounds()).map((r) => [Number(r.round), r.head]), [[1, H1]], "#1593: round 1 imported from this host's file");
  assert.ok(journal.columns('findings').includes('finding_key'));
});

const ROUND2 = review(H2, 'claude-sonnet-5-5', [P1, LOGGED]);
const JUDGED = ['R1S1=real:fixed in 9c1a2b3', 'R1C1=real:fixed in 9c1a2b3', 'S1=real:user.email is still read unguarded', 'S2=real:s.token reaches the log'];

// protects: a car report that cannot go on once the rounds file is gone, or rounds read from one machine's file after the activation
test('the review (#1593, #1597): with no rounds file, the car report continues round 1 from the journal and saves round 2 as rows', async () => {
  gone();
  await roundsOrRefuse(PR, { journal: J, marker: MARK });
  const second = report(H2, { sonnet: ROUND2, verdict: JUDGED, by: DEV });
  assert.deepEqual(second.rounds.map((r) => r.head), [H1, H2], '#1597: round 1 from the journal, round 2 continued from it');
  assert.equal((await post(second)).rounds.own.ok, true, '#1593: written as rows');
  gone();
  const loaded = await load(PR, { keep: false });
  assert.deepEqual([loaded.from, loaded.refusal, loaded.rounds?.map((r) => r.head)], ['journal', null, [H1, H2]], '#1597: the journal alone');
  assert.ok(!fs.existsSync(roundsFile(PR)), '#1597: no cache kept by a reader that asked for none');
});

// protects: one defect two reviewers saw counted twice, a repeat counted as new, or a verdict the car's own developer gave counted
test('the findings (#1584, #1598, #1594, #1574): one defect, one finding; a P1 seen again is not new, one first seen in round 2 is; only a non-author verdict counts', async () => {
  const all = /** @type {any[]} */ ((await load(PR, { keep: false })).rounds);
  const of = (/** @type {number} */ n, /** @type {string} */ id) => all[n].findings.find((/** @type {any} */ f) => f.id === id);
  assert.equal(of(0, 'C1').key, of(0, 'S1').key, '#1584: Sonnet and Codex reported one defect');
  assert.equal(of(1, 'S1').key, of(0, 'S1').key, '#1584: the same defect at the next head');
  assert.notEqual(of(1, 'S2').key, of(0, 'S1').key);
  const keys = journal.ask(`SELECT finding_id, finding_key FROM findings_latest WHERE pr = ${PR} AND head = '${H1}' ORDER BY finding_id`);
  assert.deepEqual(keys.map((r) => r.finding_key), [of(0, 'S1').key, of(0, 'S1').key], "#1598: the key carried into the journal's findings");
  assert.deepEqual(blockersOf(all, 2, 2).map((b) => [b.id, b.novelty]), [['R2S1', 'seen'], ['R2S2', 'new']], '#1594: "new" from the keys');
  assert.match(String(reviewsHold({ rounds: all, head: H2, lastRound: 2 })), /^a verdict was given by the car's own developer session claude-code:16010000\/a1601de/, '#1574: the developer judges nothing');

  gone();
  await roundsOrRefuse(PR, { journal: J, marker: MARK });
  await post(report(H2, { sonnet: ROUND2, verdict: JUDGED }));
  const judged = /** @type {any[]} */ ((await load(PR, { keep: false })).rounds);
  assert.equal(reviewsHold({ rounds: judged, head: H2, lastRound: 2 }), "round 2, the last, has a verified real P1 not yet fixed: R2S1 (an earlier round's, not new), R2S2", '#1594: a repeat still blocks');
});

const evidenceRead = (/** @type {any} */ at, /** @type {any} */ o) => evidenceOf(at, { ...o, queryImpl: ask, token: () => 't' });
const reviews = (/** @type {any} */ o) => checkReviews({ ...o, lastRound: () => 2, load, evidence: (/** @type {any} */ e) => evidenceRefusal({ ...e, read: evidenceRead }) });
/** @param {string} at */
async function queue(at) {
  car.g('checkout', '-q', at);
  const { sh, calls } = shIn(car.work, { headRefName: BRANCH });
  const out = await inDir(car.work, () => releaseCar({ pr: PR, target: TRAIN_BRANCH, train: TRAIN, sh, reviews, recordImpl: journal.record, lastRun: async () => null, releaseDate: () => '2026-11-26', headWaitMs: 0, log: () => {} })).catch((/** @type {Error} */ e) => e);
  const merged = calls.some((c) => (c[0] === 'git' && ['merge', 'push'].includes(c[1])) || (c[0] === 'gh' && c[2] === 'merge'));
  return { out, merged, head: car.g('rev-parse', 'HEAD').trim() };
}

// protects: the queue merging a car whose blocker remains, or reading anything but the journal's rounds after the activation
test("the queue (#1597, #1594, #1575): the car's PR is refused into the train branch while a blocker remains, then admitted once its fixes are verified at the head", async () => {
  gone();
  const held = await queue(H2);
  assert.equal(/** @type {any} */ (held.out).step, 'start', '#1597: held at the start');
  assert.match(String(/** @type {any} */ (held.out).message), /the reviews of PR #9713 do not let it merge: round 2, the last, has a verified real P1 not yet fixed: R2S1 \(an earlier round's, not new\), R2S2/, '#1594');
  assert.deepEqual([held.merged, held.head], [false, H2], 'nothing merged');

  await roundsOrRefuse(PR, { journal: J, marker: MARK });
  await post(report(H3, { verdict: ['R2S1=fixed:src/car.js:1 reads user?.email', 'R2S2=fixed:src/car.js:2 logs no token'] }));
  gone();
  const status = journal.ask(`SELECT finding_key, status, head, verifier FROM finding_status_latest WHERE pr = ${PR} ORDER BY status`);
  assert.deepEqual(status.map((s) => [s.status, s.head, s.verifier]), [['fixed', H3, VERIFIER.id], ['fixed', H3, VERIFIER.id]], "#1584: the two defects' statuses, each set by the verifier's verdict at its head");
  assert.equal(new Set(status.map((s) => s.finding_key)).size, 2);

  const back = journal.aside('review_rounds');
  const blind = await queue(BRANCH);
  back();
  assert.match(String(/** @type {any} */ (blind.out).message), /the journal is their authority since its activation .*rounds-9713\.json is not read in its place \(#1597\)$/, '#1597: after the activation a missing table refuses, never the file');
  assert.equal(blind.merged, false);

  const admitted = await queue(BRANCH);
  assert.ok(!(admitted.out instanceof Error), `#1575: admitted: ${String(/** @type {any} */ (admitted.out)?.message)}`);
  assert.equal(admitted.merged, true, 'merged into the train branch');
});

const RELEASE_HEAD = 'e'.repeat(40);
/** @param {{ refresh: () => void, station?: () => { dir: string, version: string | null } }} [over] */
async function release(over = { refresh: () => {} }) {
  /** @type {string[]} */
  const said = [];
  const sh = (/** @type {string} */ cmd, /** @type {string[]} */ args) => {
    if (args.includes('MERGE_HEAD')) throw new Error('no merge');
    if (cmd === 'gh') return JSON.stringify({ headRefOid: RELEASE_HEAD, headRefName: TRAIN_BRANCH, title: 'Release 0.9.95' });
    if (cmd === 'git' && args[0] === 'fetch') throw new Error('the smoke stops at the merge');
    return args[0] === 'rev-parse' && args[1] === 'HEAD' ? RELEASE_HEAD : '';
  };
  const go = (/** @type {any} */ o) => checkGo({ ...o, ...over, read: inputs, off: false });
  const out = await releaseCar({ pr: 9714, target: 'main', train: TRAIN, dryRun: true, sh, go, readFile: () => '', log: (l) => said.push(l), mainStartImpl: () => ({ copyUpdate: null, carVersion: '0.9.95.0' }) }).catch((/** @type {Error} */ e) => e);
  return { message: String(/** @type {Error} */ (out).message), said };
}

// protects: a train released into main on a plan the owner never approved, or on a go withdrawn
test("the release into main (#1592): admitted with the plan unchanged; after a plan edit refused until a fresh go; unticking revokes the go", async () => {
  const kept = await release();
  assert.match(kept.message, /^bring origin\/main in: the smoke stops at the merge/, '#1592: past the go');
  assert.ok(kept.said.includes(`== the go: ${goVerdict(await inputs(), { train: TRAIN }).text}`), '#1592: the go said');

  const R2 = edit(2, T('12:00'), 'conductor', plan({ touches: '`src/car.js`, `src/more.js`' }));
  await tick([R2, R1, R0], T('12:10'));
  assert.match((await release()).message, /^the go: train #9595's plan moved after the go of 2026-11-26T09:00:00Z by @owner .*plan:9584:touches: src\/car\.js → src\/car\.js src\/more\.js/, '#1592: a plan edit after the go');

  const R3 = edit(3, T('12:20'), 'owner', plan({ ticked: false, touches: '`src/car.js`, `src/more.js`' }));
  await tick([R3, R2, R1, R0], T('12:30'));
  assert.match((await release()).message, /^the go: train #9595's go is withdrawn/, '#1592: unticking revokes it');

  const R4 = edit(4, T('12:40'), 'owner', plan({ touches: '`src/car.js`, `src/more.js`' }));
  const fresh = await tick([R4, R3, R2, R1, R0], T('12:50'));
  assert.equal(fresh.get('go_edit'), 'UCE_4', '#1592: a fresh go');
  assert.match((await release()).message, /^bring origin\/main in: /, '#1592: admitted on the fresh go');
});

/**
 * The release into main with the queue's own refresh, under the station's home; skipped, saying why, where there is none.
 * @param {{ skip: (why: string) => void }} t @param {ReturnType<typeof previousStation>} previous
 */
async function againstStation(t, previous) {
  if (previous.why !== undefined) return t.skip(previous.why);
  const { env } = previous;
  const home = process.env.HOME;
  const sh = liveSh({ exec: /** @type {any} */ ((/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {object} */ opts) => execFileSync(cmd, args, { ...opts, env })) });
  process.env.HOME = env.HOME;
  try {
    const [cmd, args] = refreshCommand(TRAIN, { env });
    const out = await release({ refresh: () => sh(cmd, args), station: () => stationOf(env) });
    return { ...out, args, lock: path.join(stateDir(), 'dispatch-tick.lock') };
  } finally {
    process.env.HOME = home;
  }
}
const filesUnder = (/** @type {string} */ dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => !e.isDirectory()).map((e) => path.join(e.parentPath, e.name)).sort();

// protects: [2336-7a895c] a release into main no station of the release before can check, held at its own go (#1725), or a smoke on the deployment's tick lock
test("[2336-fd894d] the release into main passes the go through the previous release's own ingest.mjs, its lock and files in the test's folder", async (t) => {
  const home = String(process.env.HOME);
  const before = filesUnder(home);
  const previous = previousStation(path.join(DIR, 'previous'));
  const out = await againstStation(t, previous);
  if (!out || previous.why !== undefined) return;
  assert.match(out.message, /^bring origin\/main in: the smoke stops at the merge/, `past the go on v${previous.version}`);
  assert.ok(out.said.includes(`== the go: ${goVerdict(await inputs(), { train: TRAIN }).text}`), 'the go said');
  assert.ok(out.args.includes(path.join(previous.dir, 'train/ingest.mjs')), "the station's own ingest.mjs, not this tree's");
  assert.ok(out.args.includes(out.lock) && out.lock.startsWith(DIR + path.sep), "the tick lock is the test's");
  assert.deepEqual(filesUnder(String(previous.env.HOME)), [out.lock], 'the lock alone is written');
  assert.deepEqual(filesUnder(home), before, "nothing in the caller's own home");
});

// protects: a station too old for the go check read as a passing go, or as a failure that names no station (the 0.7.41 hold)
test("[2336-04533b] the release into main is held, naming the station's version, when its ingest.mjs refuses --refresh", async (t) => {
  const previous = previousStation(path.join(DIR, 'refusing'));
  if (previous.why === undefined) {
    fs.writeFileSync(path.join(previous.dir, 'train/ingest.mjs'), "import { parseArgs } from 'node:util';\ntry {\n  parseArgs({ options: { check: { type: 'boolean' } } });\n} catch (error) {\n  process.stderr.write(`${error.message}\\n`);\n  process.exit(2);\n}\n");
  }
  const out = await againstStation(t, previous);
  if (!out || previous.why !== undefined) return;
  assert.ok(out.message.startsWith(`the go: the station's ingest.mjs (${previous.dir}, v${previous.version}) has no --refresh`), out.message);
});

/** A repository of `tags`, its VERSION 0.8.9, once cloud-test.sh's packing step ran in it. @param {string} name @param {string[]} tags */
function tagged(name, tags) {
  const root = path.join(DIR, name);
  fs.mkdirSync(path.join(root, 'lib'), { recursive: true });
  fs.copyFileSync(path.join(systemRoot(), 'lib/release.mjs'), path.join(root, 'lib/release.mjs'));
  const git = (/** @type {string[]} */ ...args) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'pipe' });
  git('init', '-q');
  for (const version of [...tags, '0.8.9']) {
    fs.writeFileSync(path.join(root, 'VERSION'), `${version}\n`);
    git('add', '-A');
    git('commit', '-qm', version);
    if (tags.includes(version)) git('tag', `v${version}`);
  }
  git('tag', 'v-not-a-release');
  const step = /^if \[ "\$rt" = \. \]; then\n {2}\{ previous=[\s\S]*?\nfi$/m.exec(fs.readFileSync(path.join(systemRoot(), 'ci/cloud-test.sh'), 'utf8'))?.[0];
  fs.mkdirSync(path.join(root, 'extra/ci'), { recursive: true });
  const said = execFileSync('bash', ['-c', `set -euo pipefail\nrt=. tmp=.\n${step}\necho "== goes on"`], { cwd: root, encoding: 'utf8', stdio: 'pipe' });
  return { root, said, packed: path.join(root, 'extra/ci/previous-release.tgz') };
}

// protects: the smoke walked against a release after this one, or the wrong hotfix, in the cloud or in a checkout
test('#2336 the previous release is the newest at or below VERSION, packed by cloud-test.sh and archived from a checkout alike', () => {
  const { root, said, packed } = tagged('tagged', ['0.8.2', '0.8.8', '0.8.8.1', '0.8.10']);
  assert.equal(said, '== goes on\n');
  assert.equal(previousStation(path.join(DIR, 'archived'), { root }).version, '0.8.8.1');
  fs.mkdirSync(path.join(root, 'ci'));
  fs.renameSync(packed, path.join(root, 'ci/previous-release.tgz'));
  fs.rmSync(path.join(root, '.git'), { recursive: true });
  assert.equal(previousStation(path.join(DIR, 'unpacked'), { root }).version, '0.8.8.1');
});

// protects: a checkout with no release tag failing the smoke, or the packing's failure stopping every cloud run
test('[2336-5449ec] with no previous release to pack or archive, the packing warns and goes on, and the step skips and says why', async () => {
  const { root, said, packed } = tagged('untagged', ['0.8.10']);
  assert.match(said, /^== WARNING: no previous release could be packed: .*\n== goes on\n$/);
  assert.equal(fs.existsSync(packed), false);
  /** @type {string[]} */
  const skipped = [];
  assert.equal(await againstStation({ skip: (why) => void skipped.push(why) }, previousStation(path.join(DIR, 'none'), { root })), undefined);
  assert.match(skipped.join('\n'), /^no previous release to run as the station: no ci\/previous-release\.tgz .* has no release tag at or below 0\.8\.9 /);
});

// protects: an SQLite journal of an earlier version losing its rows, or left without the train's tables, when this version opens it
test('an older SQLite journal (#1584, #1593) is upgraded when it is opened, its rows kept', async () => {
  const dir = path.join(DIR, 'older');
  const old = previousJournal(dir);
  const at = T('13:00');
  const rows = { findings: [{ pr: PR, head: H1, finding_id: 'S1', recorded_at: at, source: 'smoke', verdict: 'real' }], train_inputs: [{ event_id: 'e1', train_issue: TRAIN, input: 'lanes', value: '2', said_at: at }] };
  assert.equal((await old.record(rows)).ok, true);
  const later = path.join(dir, 'opened-later.db');
  old.db.prepare('VACUUM INTO ?').run(later);
  const db = readyJournal(openDatabase(later));
  try {
    const names = (/** @type {string} */ table) => db.prepare(`PRAGMA table_info("${table}")`).all().map((c) => c.name);
    assert.ok(names('findings').includes('finding_key'), '#1584: findings.finding_key added');
    assert.ok(names('review_rounds').length && names('finding_status').length, '#1593, #1584: the new tables made');
    assert.deepEqual([db.prepare('SELECT finding_id, verdict, finding_key FROM findings').all().map((r) => ({ ...r })), db.prepare('SELECT value FROM train_inputs').all().map((r) => r.value)], [[{ finding_id: 'S1', verdict: 'real', finding_key: null }], ['2']], 'no row lost');
  } finally {
    db.close();
  }
});
