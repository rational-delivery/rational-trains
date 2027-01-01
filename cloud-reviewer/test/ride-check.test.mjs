import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { openDatabase } from '../../lib/sqlite.mjs';
import { REPO } from '../../lib/test-names.mjs';
import { ID_OF, trainStateRow } from '../../quality/journal.mjs';
import { STAGES } from '../../quality/reviews.mjs';
import { insertRows, query, readyJournal } from '../../quality/sqlite-journal.mjs';
import { carKey, machineFile, outboxDir, RECEIPTS } from '../../quality/telemetry.mjs';
import { MARK as DEPLOYMENT_MARK } from '../../train/deployment.mjs';
import { main, RIDE, WAIT } from '../../train/ride-check.mjs';
import { commentsSaid, restCarsSaid } from '../../ci/test/fixtures/issue-gh.mjs';
import { evaluate, exitOf, MARK, releaseFacts, statusFacts, UNKNOWN, verdictOf } from '../../train/ride-rungs.mjs';

const TRAIN = 50;
const CARS = [
  { car: 51, pr: 61 },
  { car: 52, pr: 62 },
];
const SALT = 'a'.repeat(64);
const SHA = 'c0ffee0123456789abcdef0123456789abcdef01';
const VERSION = '0.5.3.1';
const at = (/** @type {number} */ minute) => new Date(Date.UTC(2026, 10, 4, 10, minute)).toISOString();
const homes = fs.mkdtempSync(path.join(os.tmpdir(), 'ride-check-'));
after(() => fs.rmSync(homes, { recursive: true, force: true }));

/** The read of the train's comments, whose bodies it needs. */
const ofComments = (/** @type {string[]} */ args) => args.some((a) => a.startsWith(`repos/${REPO}/issues/${TRAIN}/comments`));

const put = (db, table, rows) => insertRows(table, rows.map((r) => ({ repo: REPO, ...r })), { idOf: ID_OF[table], db });

/**
 * A two-car cart that has arrived, as its journal, GitHub, origin/main and the outbox hold it; `drop` takes one fact away.
 * @param {{ drop?: string, states?: string[], forced?: boolean }} [o]
 */
/** @param {string} drop @param {number} car */
function landing(drop, car) {
  const late = car === 52 && { 'landing:4ms': 4, 'landing:2s': 2000 }[drop];
  return (/** @type {string | number} */ stage, /** @type {string | number} */ m) => (late && stage === 'review_landed' ? new Date(Date.parse(at(25)) + late).toISOString() : at(Number(m)));
}

function world({ drop = '', states = ['draft', 'ready', 'running', 'arrived'], forced = false } = {}) {
  const db = readyJournal(openDatabase(':memory:'));
  put(db, 'trains', states.map((state, i) => trainStateRow({ train: TRAIN, state, kind: 'cart', version: VERSION, source: 'signal', recordedAt: at(i) })));
  if (forced) put(db, 'trains', [trainStateRow({ train: TRAIN, state: 'draft', forced: true, source: 'signal', recordedAt: at(5) })]);
  for (const { car, pr } of CARS) {
    const merged = !(drop === 'merge' && car === 52);
    put(db, 'cars', [{ pr, recorded_at: at(40), source: 'record', car_issue: car, train_issue: TRAIN, state: merged ? 'MERGED' : 'OPEN', branch: `feat/${car}-x`, merge_commit: merged ? SHA : null }]);
    const stages = [['tests_end', 9], ['pr_opened', 10], ['review_landed', 20], ['round_recorded', 25], ['tests_end', 30], ['merged', 40]].filter(([s]) => !(drop === `stage:${s}` && car === 52));
    const order = drop === 'order' && car === 52 ? stages.map(([s, m]) => [s, s === 'review_landed' ? 5 : m]) : stages;
    const ts = landing(drop, car);
    put(db, 'car_events', order.map(([stage, minute], i) => ({ event_id: `${pr}:${stage}:${i}`, recorded_at: at(Number(minute)), source: 'record', ts: ts(stage, minute), stage, pr })));
    if (!(drop === 'tests' && car === 52)) put(db, 'test_runs', [{ run_id: `run-${pr}`, recorded_at: at(30), source: 'cloud-test', verdict: 'PASSED', from_summary: true, pr }]);
    put(db, 'review_runs', [{ pr, head: SHA, reviewer: 'sonnet', recorded_at: at(20), source: 'claude-pr', round: 1, gate: drop === 'gate' && car === 52 ? 'FAIL (1 critical finding)' : 'PASS' }]);
  }
  if (drop !== 'closeout-review') put(db, 'review_runs', [{ pr: 70, head: SHA, reviewer: 'claude', recorded_at: at(45), source: 'claude-train', train_issue: TRAIN }]);

  const home = fs.mkdtempSync(path.join(homes, 'home-'));
  const box = outboxDir({ home, deployment: null });
  fs.mkdirSync(box, { recursive: true });
  fs.mkdirSync(path.dirname(machineFile(home, null, 'salt')), { recursive: true });
  if (drop !== 'salt') fs.writeFileSync(machineFile(home, null, 'salt'), `${SALT}\n`);
  const keys = CARS.map(({ car }) => carKey(SALT, REPO, car));
  const answered = ['receipt', 'rejected'].includes(drop) ? keys.slice(0, 1) : keys;
  fs.writeFileSync(path.join(box, RECEIPTS), `${answered.map((k, i) => JSON.stringify({ car_key: k, answer: drop === '409' && i === 1 ? 409 : 202, day: '2026-11-04' })).join('\n')}\n`);
  if (['rejected', 'rejected-then-taken'].includes(drop)) {
    fs.mkdirSync(path.join(box, 'rejected'));
    fs.writeFileSync(path.join(box, 'rejected', `telemetry-car.${keys[1]}.json`), '{}');
  }

  const comments = drop === 'retrospective' ? [{ body: 'a note' }] : [{ body: 'a note' }, { body: `## Retrospective: train #${TRAIN} (Canary, ${VERSION})\n\nWent well.` }];
  /** @type {string[][]} */
  const gh = [];
  const io = {
    read: (/** @type {string} */ sql) => query(sql, { db }),
    gh: (/** @type {string[]} */ args) => {
      gh.push(args);
      if (args.some((a) => a.startsWith(`repos/${REPO}/issues/${TRAIN}/sub_issues`))) return restCarsSaid(CARS.map((c) => c.car));
      if (ofComments(args)) return commentsSaid(comments.map((c, id) => ({ id, ...c })));
      if (args[0] === 'issue' && args[1] === 'list') return JSON.stringify([{ number: 53, title: `Close-out: ${drop === 'capital' ? 'Train' : 'train'} #${TRAIN} (v${VERSION})`, state: drop === 'close-out' ? 'OPEN' : 'CLOSED' }, { number: 54, title: `Close-out: train #${TRAIN}0`, state: 'OPEN' }]);
      return assert.fail(`gh ${args.join(' ')}`);
    },
    git: (/** @type {string[]} */ args) => {
      if (args[0] === 'fetch') return { status: 0, stdout: '' };
      const file = args[1]?.replace('origin/main:', '');
      if (file === 'VERSION') return { status: 0, stdout: drop === 'version' ? '0.5.3.0\n' : `${VERSION}\n` };
      if (file === 'CHANGELOG.md') return { status: 0, stdout: `# Changelog\n\n## ${VERSION} — 2026-11-04\n\n- the cart\n` };
      return { status: 128, stdout: '' };
    },
    settings: { get: (/** @type {string} */ k) => ({ repoOwner: 'example-owner', repoName: 'example-repo', closeoutReviewers: 'claude', telemetry: 'on', versionFile: 'VERSION', notesChangelog: 'CHANGELOG.md' })[k] ?? null },
    home,
  };
  return { io, gh, keys };
}

/** @param {ReturnType<typeof world>} w @param {string[]} [argv] */
function ride(w, argv = []) {
  /** @type {string[]} */
  const out = [];
  const code = main(['--train', String(TRAIN), ...argv], { io: /** @type {any} */ (w.io), out: (l) => out.push(l) });
  return { code, out, text: out.join('\n') };
}

// protects: an arrived two-car cart reads every rung ✅, exit 0, with each car's car_key printed and no setting's value
test('#208 an arrived cart reads every rung ✅ and prints its car_keys', () => {
  const w = world();
  const r = ride(w);
  assert.equal(r.code, 0, r.text);
  assert.equal(r.out.filter((l) => l.startsWith('✅ ')).length, 15, r.text);
  assert.ok(!r.out.some((l) => l.startsWith('❌') || l.startsWith(WAIT)), r.text);
  for (const [i, key] of w.keys.entries()) assert.ok(r.out.includes(`   #${CARS[i].car}: car_key ${key}`), r.text);
  assert.match(r.text, /✅ states: draft → ready → running → arrived/);
  assert.match(r.text, /✅ release: VERSION and CHANGELOG\.md on origin\/main carry 0\.5\.3\.1/);
  assert.doesNotMatch(r.text, /example-project|example_dataset/);
  assert.match(r.out.at(-1) ?? '', /^every rung ✅$/);
  assert.equal(ride(world({ drop: 'capital' })).code, 0, 'a close-out is known by its number, its title in any case');
  for (const drop of ['409', 'rejected-then-taken', 'landing:4ms']) {
    const later = ride(world({ drop }));
    assert.equal(later.code, 0, `${drop}: a 409, or a receipt after a rejection, is the receiver's acknowledgment\n${later.text}`);
    assert.match(later.text, /✅ telemetry: #52: acknowledged by the receiver/);
  }
});

// protects: each rung with its one row, comment or receipt taken away reads ⏳ (exit 2) or ❌ (exit 1) with its own line
test('#208 a rung with its one fact taken away is ⏳ or ❌, with its line', () => {
  /** @type {[{ drop?: string, states?: string[], forced?: boolean }, number, RegExp][]} */
  const cases = [
    [{ states: ['draft', 'ready', 'running'] }, 2, /⏳ states: draft → ready → running, waiting for arrived/],
    [{ states: ['draft', 'running', 'ready', 'arrived'] }, 1, /❌ states: out of order: draft → running → ready → arrived/],
    [{ states: ['draft', 'ready', 'arrived'] }, 1, /❌ states: arrived without running/],
    [{ forced: true }, 1, /❌ states: a forced move after ready/],
    [{ drop: 'merge' }, 2, /⏳ cars: #52: PR #62 is open, waiting for its merge/],
    [{ drop: 'stage:round_recorded' }, 2, /⏳ ride: #52: no round_recorded in car_events yet/],
    [{ drop: 'order' }, 1, /❌ ride: #52: pr_opened after review_landed/],
    [{ drop: 'landing:2s' }, 1, /❌ ride: #52: review_landed after round_recorded/],
    [{ drop: 'tests' }, 2, /⏳ tests: #52: no run with the verdict PASSED yet/],
    [{ drop: 'gate' }, 2, /⏳ reviews: #52: no sonnet review whose gate is PASS yet/],
    [{ drop: 'closeout-review' }, 2, /⏳ reviews: the close-out: no train review yet by claude/],
    [{ drop: 'version' }, 2, /⏳ release: origin\/main's VERSION is 0\.5\.3\.0, not 0\.5\.3\.1 yet/],
    [{ drop: 'close-out' }, 2, /⏳ close-out: #53 still open/],
    [{ drop: 'retrospective' }, 2, /⏳ retrospective: no comment on #50 opens with ## Retrospective yet/],
    [{ drop: 'receipt' }, 2, /⏳ telemetry: #52: no 202 or 409 in receipts\.jsonl yet/],
    [{ drop: 'salt' }, 2, /⏳ telemetry: no salt on this machine yet/],
    [{ drop: 'rejected' }, 1, /❌ telemetry: #52: its envelope is in the outbox's rejected\//],
  ];
  for (const [o, code, line] of cases) {
    const r = ride(world(o));
    assert.equal(r.code, code, `${JSON.stringify(o)}\n${r.text}`);
    assert.match(r.text, line, JSON.stringify(o));
    assert.equal(r.out.filter((l) => l.startsWith('❌ ') || l.startsWith(`${WAIT} `)).length, 2, `${JSON.stringify(o)}: one rung's line, then the summary\n${r.text}`);
  }
});

// protects: the checker's stages and every stage the fixture writes are STAGES' own, so neither drifts from the writers
test('#208 the ride reads stages of STAGES alone', () => {
  for (const stage of RIDE) assert.ok(STAGES.includes(stage), `${stage} is no stage of STAGES (quality/reviews.mjs)`);
  const w = world();
  const stages = w.io.read('SELECT DISTINCT stage FROM `{{project}}.{{dataset}}.car_events`').map((r) => r.stage);
  assert.ok(stages.length >= RIDE.length);
  for (const stage of stages) assert.ok(STAGES.includes(stage), `the fixture writes ${stage}, no stage of STAGES`);
});

// protects: --wait reads again every 5 minutes, and a train still running at the deadline is exit 1 naming what waits
test('#208 --wait 1 on a running train exits 1 after its deadline, naming the waiting rungs', () => {
  const w = world({ states: ['draft', 'ready', 'running'], drop: 'receipt' });
  let clock = 0;
  /** @type {number[]} */
  const slept = [];
  /** @type {string[]} */
  const out = [];
  const code = main(['--train', String(TRAIN), '--wait', '1'], { io: /** @type {any} */ (w.io), out: (l) => out.push(l), now: () => clock, sleep: (ms) => (slept.push(ms), (clock += ms)) });
  assert.equal(code, 1, out.join('\n'));
  assert.deepEqual(slept, [60_000]);
  assert.equal(out.at(-1), '❌ the deadline (1 min) passed, still waiting: states, telemetry');
  assert.equal(w.gh.filter(ofComments).length, 2);
  assert.ok(w.gh.filter((a) => !ofComments(a)).every((a) => !a.join(' ').includes('body')), 'no issue body is read: the cars are the sub-issues, the version the trains rows');
  assert.equal(main(['--train', 'x'], { io: /** @type {any} */ (w.io), out: () => {} }), 64);

  const blip = world();
  let calls = 0;
  const gh = blip.io.gh;
  blip.io.gh = (/** @type {string[]} */ args) => (calls++ === 0 ? assert.fail('a GitHub blip') : gh(args));
  assert.equal(main(['--train', String(TRAIN), '--wait', '10'], { io: /** @type {any} */ (blip.io), out: () => {}, now: () => clock, sleep: (ms) => (clock += ms) }), 0, 'an unreadable read under --wait is read again');
  assert.equal(main(['--train', String(TRAIN)], { io: /** @type {any} */ ({ ...blip.io, gh: () => assert.fail('down') }), out: () => {} }), 1, 'without --wait it is ❌ at once');
});

// protects: a historical ride check claiming missing receipts where the snapshot never read the acknowledgment (#1146)
test('#1146 telemetry the snapshot has no reading for is ❔ with its reason, ⏳ only for a car the reading names as waiting', () => {
  const trains = ['draft', 'ready', 'running', 'arrived'].map((state, i) => ({ state, recorded_at: at(i), version: VERSION }));
  const cars = [51, 52].map((car) => ({ pr: car + 10, car_issue: car, state: 'MERGED', merge_commit: SHA, repo: REPO }));
  const base = { train: TRAIN, trains, cars, events: [], tests: [], reviews: [], closeoutReviewers: [], files: { version: 'VERSION', changelog: 'CHANGELOG.md' } };
  const sent = (/** @type {any} */ t, /** @type {any[]} */ acks) => evaluate({ ...base, ...statusFacts(TRAIN, t, { consent: 'on', salted: true, cars: acks }, null) }).lines.filter((l) => l.rung === 'telemetry').map((l) => `${l.mark} ${l.text}`);
  assert.deepEqual(sent(null, [{ train: 99, car: 51, ack: 'taken' }]), [`${UNKNOWN} not read: the telemetry reading names none of these cars (the snapshot reads the trains it follows)`]);
  const train = { train: TRAIN, closeout: { state: 'none' }, ride: { sub_issues: [51, 52], closeout_open: null, retrospective: false, release: null } };
  assert.deepEqual(sent(train, [{ train: TRAIN, car: 51, ack: 'waiting' }]), [
    `${WAIT} #51: no 202 or 409 in ${RECEIPTS} yet: the tick exports and sends after the train's arrival`,
    `${UNKNOWN} #52: not read: the telemetry reading has no answer for it`,
  ]);
});

// protects: telemetry off by choice read as a failed ride on every arrived train (#1419)
test('#1419 telemetry off by choice is ⚪ and passes; on, a rejected envelope fails, a waiting one waits, a taken one passes', () => {
  const base = { train: TRAIN, trains: [], cars: [{ pr: 61, car_issue: 51, state: 'MERGED', merge_commit: SHA, repo: REPO }], events: [], tests: [], reviews: [], closeoutReviewers: [], files: { version: 'VERSION', changelog: 'CHANGELOG.md' } };
  const ride = { train: TRAIN, ride: { sub_issues: [51], closeout_open: false, retrospective: true, release: null } };
  const read = (/** @type {any} */ telemetry) => {
    const lines = [{ mark: MARK.ok, rung: 'states', text: 'x' }, ...evaluate({ ...base, ...statusFacts(TRAIN, ride, telemetry, null) }).lines.filter((l) => l.rung === 'telemetry')];
    return [lines[1].mark, verdictOf(lines), exitOf(lines)];
  };
  const on = (/** @type {string} */ ack) => ({ consent: 'on', salted: true, cars: [{ train: TRAIN, car: 51, ack }] });
  assert.deepEqual(read({ consent: 'off', salted: false, cars: [] }), ['⚪', 'arrived', 0]);
  assert.deepEqual(read(on('taken')), [MARK.ok, 'arrived', 0]);
  assert.deepEqual(read(on('waiting')), [WAIT, 'waiting', 2]);
  assert.deepEqual(read(on('rejected')), [MARK.bad, 'failed', 1]);
});

// protects: a fact the snapshot never carried read as false, so the status server's ride check guesses where it should say unread (#1111)
test('#1111 the shared evaluator on the snapshot\'s facts: each read fact a rung, each unread one ❔ with its reason', () => {
  const trains = ['draft', 'ready', 'running', 'arrived'].map((state, i) => ({ state, recorded_at: at(i), version: VERSION }));
  const base = { train: TRAIN, trains, cars: [{ pr: 61, car_issue: 51, state: 'MERGED', merge_commit: SHA, repo: REPO }], events: [], tests: [], reviews: [], closeoutReviewers: [], files: { version: 'VERSION', changelog: 'CHANGELOG.md' } };
  const train = { train: TRAIN, closeout: { state: 'filed', issue: 53 }, ride: { sub_issues: [51], closeout_open: false, retrospective: true, release: { main: VERSION, heading: true } } };
  const telemetry = { consent: 'on', salted: true, cars: [{ train: TRAIN, car: 51, ack: 'taken' }, { train: 99, car: 51, ack: 'rejected' }] };
  const marks = (/** @type {any} */ f) => Object.fromEntries(evaluate({ ...base, ...f }).lines.filter((l) => !['cars', 'ride', 'tests', 'reviews'].includes(l.rung)).map((l) => [l.rung, `${l.mark} ${l.text}`]));
  assert.deepEqual(marks(statusFacts(TRAIN, train, telemetry, null)), {
    states: '✅ draft → ready → running → arrived',
    release: `✅ VERSION and CHANGELOG.md on origin/main carry ${VERSION}`,
    'close-out': '✅ #53 closed',
    retrospective: `✅ a comment on #${TRAIN} opens with ## Retrospective`,
    telemetry: '✅ #51: acknowledged by the receiver (202, or 409: taken before)',
  });
  const bare = marks(statusFacts(TRAIN, { train: TRAIN, closeout: { state: 'filed', issue: 53 } }, null, null));
  assert.equal(Object.values(bare).filter((v) => v.startsWith(UNKNOWN)).length, 4);
  assert.match(bare.release, /not read: the snapshot names #50 without its ride facts/);
  assert.match(bare.telemetry, /not read: the snapshot carries no telemetry status yet/);
  const later = marks(statusFacts(TRAIN, { ...train, ride: { ...train.ride, closeout_open: null } }, { ...telemetry, salted: false }, null));
  assert.match(later['close-out'], /❔ not read: the station has not read the close-out's state yet/);
  assert.match(later.telemetry, /⏳ no salt on this machine yet/);
  assert.match(marks(statusFacts(TRAIN, { ...train, closeout: { state: 'none' } }, telemetry, null))['close-out'], /⏳ no "Close-out: train #50" issue yet/);
  assert.match(marks(statusFacts(TRAIN, train, telemetry, 'no snapshot here yet'))['close-out'], /❔ not read: no snapshot here yet/);
  assert.deepEqual([verdictOf([{ mark: UNKNOWN, rung: 'x', text: '' }]), verdictOf([{ mark: '✅', rung: 'x', text: '' }])], ['unknown', 'arrived']);
  assert.deepEqual(releaseFacts(VERSION, `${VERSION}\n`, `## ${VERSION} — 2026-11-04\n`), { main: VERSION, heading: true });
  assert.deepEqual(MARK, { ok: DEPLOYMENT_MARK.ok, bad: DEPLOYMENT_MARK.bad }, "deployment.mjs's marks");
});
