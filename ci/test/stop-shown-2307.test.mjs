// Imported first: the made-up names, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { validateSnapshot } from '../../lib/status-schema.mjs';
import { linksView, trainPane } from '../../hooks/train-pane.mjs';
import { hubView } from '../../hooks/ui-kit.mjs';
import { ghRun } from '../../lib/code-host/github/gh/run.mjs';
import { run as laneBlock } from '../../train/lane-block.mjs';
import { limitStop, recordStop, standingStops, STOPS_DIR } from '../../lib/stops.mjs';
import { decide } from '../../train/notify-decisions.mjs';
import { allViews } from '../../train/ops/core/model.mjs';
import { build } from '../../train/snapshot.mjs';
import { bandOf, linesOf } from '../../train/watch/trains-line.mjs';

const AT = '2026-12-09T10:24:17.000Z';
const NOW = new Date('2026-12-09T10:25:00.000Z');
const TRAINS = [{ train_issue: '3', state: 'running', state_at: '2026-12-09T09:00:00.000Z', kind: null, short_name: 'First', version: '0.1.0' }];
const TRIP = { step_id: '3:t1', train_issue: '3', status: 'open', title: "Tripwire t1: PR #9 of #8 waits for the owner's decision on CI", ts: '2026-12-09T10:00:00.000Z', issue: 3, ordinal: 1, kind: 'decision', blocks: null };
const LIMIT = 'gh: You have exceeded a secondary rate limit. Please wait a few minutes before you try again.';
const E = new Proxy({}, { get: (_, type) => (/** @type {any} */ props) => ({ type, props }) });

/** @param {any[]} stops @param {any[]} [steps] */
function snapshotOf(stops, steps = [], trains = TRAINS) {
  const rows = { cars: [], reviews: [], tests: [], costs: [], steps, gates: [], handbacks: [], roles: [], events: [], inputs: [], trains };
  return build({ trains }, { by: 'dispatcher', at: AT, repo: REPO, deployment: null, rowsAt: AT, journalError: null, dispatcher: null, beats: {}, lanes: {}, versions: null, closeoutReviewers: null, systemName: 'Shop', inbox: { rows: [], at: AT, error: null }, inputsAt: AT, inputsReadAt: AT, status: { rows, error: null }, previous: null, stops });
}

/** The three views of one snapshot: the status line, the band, and the train pane drawn. @param {any} snap @param {string} shop */
function seen(snap, shop) {
  const [row] = linesOf([snap], NOW);
  const band = bandOf(path.join(shop, 'src'), [{ key: '', snap }], NOW);
  const views = allViews({ fetched_at: AT, calls: { status: { ok: true, data: { status: snap.status, snapshot: { at: snap.at } } } } });
  const pane = JSON.stringify(trainPane({ plugin: { root: '/p' } }, E, { views, cols: 100, now: NOW.getTime(), error: null, hub: hubView(), links: linksView() }));
  return { line: row.line, holds: row.holds, badge: band?.badge.text, tip: band?.marks.map((m) => m.tip).join(' | ') ?? '', pane };
}

/** @param {string} prefix */
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), `stop-2307-${prefix}-`));

function product() {
  const dir = tmp('product');
  fs.mkdirSync(path.join(dir, '.git'));
  fs.writeFileSync(path.join(dir, 'rational-trains.env'), 'RT_SYSTEM_NAME=Shop\n');
  return dir;
}

/** A GitHub that limits `limited` calls, then answers; each sleep moves the clock and hands the moment to `during`. */
function limitedGh(limited, during = () => {}) {
  const s = { t: Date.parse(AT), calls: 0 };
  return {
    now: () => s.t,
    sleep: (/** @type {number} */ ms) => {
      during();
      s.t += ms;
    },
    run: () => {
      s.calls += 1;
      if (s.calls <= limited) throw Object.assign(new Error('Command failed'), { stderr: LIMIT });
      return 'answer\n';
    },
  };
}

/** @param {ReturnType<typeof seen>} v @param {string} why */
function quiet(v, why) {
  assert.doesNotMatch(v.line, /👉|❌/, why);
  assert.equal(v.badge, 'RUNNING', why);
  assert.ok(!v.pane.includes('"children":"Waits for you"'), why);
}

// protects: [2307-e82a7d] RUNNING 0/2 on the line and the band, and nothing under "Waits for you", while a car was blocked, the tripwire held, auto mode refused a command and GitHub's limit held a tool
test('[2307-e82a7d] a blocked car, a tripwire hold, a refused command and a GitHub limit each show in the status line, the band and the pane', () => {
  const dir = tmp('state');
  const shop = product();
  try {
    assert.equal(laneBlock(['--train', '3', '--car', '7', '--block', 'auto mode refused npm install: TypeScript 7 broke sonarjs'], { dir, after: () => {} }).code, 0);
    const blocked = snapshotOf(standingStops(dir));
    assert.deepEqual(validateSnapshot(blocked), [], 'the schema takes a stop');
    assert.deepEqual(blocked.status.waiting.map((w) => [w.kind, w.car, w.stop]), [['blocked', 7, 'blocked-3-7']]);
    const car = seen(blocked, shop);
    assert.match(car.line, /❌ (car #7 blocked|#7)$/);
    assert.equal(car.badge, 'CAR STOPPED');
    assert.ok(car.pane.includes('car #7 blocked: auto mode refused npm install'), car.pane);

    fs.rmSync(path.join(dir, STOPS_DIR), { recursive: true });
    assert.equal(laneBlock(['--train', '3', '--refused', 'git push origin train/0.1.0'], { dir, after: () => {} }).code, 0);
    const refused = seen(snapshotOf(standingStops(dir)), shop);
    assert.match(refused.line, /👉 your call$/);
    assert.equal(refused.holds, true);
    assert.equal(refused.badge, 'WAITS FOR YOU');
    assert.match(refused.tip, /^Waits for you: the conductor's command was refused: git push origin train\/0\.1\.0 · rule on the refused command/);
    assert.ok(refused.pane.includes("the conductor's command was refused: git push origin train/0.1.0"), refused.pane);

    const trip = seen(snapshotOf([], [TRIP]), shop);
    assert.match(trip.line, /👉 your call$/);
    assert.equal(trip.badge, 'WAITS FOR YOU');
    assert.match(trip.tip, /Tripwire t1/);
    assert.ok(trip.pane.includes('Tripwire t1: PR #9 of #8'), trip.pane);
  } finally {
    for (const d of [dir, shop]) fs.rmSync(d, { recursive: true, force: true });
  }
});

// protects: [2307-e82a7d] a GitHub limit seen only in tmux: the stop stands from the first sleep, with its tool and what to do
test('[2307-e82a7d] a GitHub limit stands in all three views while gh.mjs sleeps through it, on RT_TRAIN', () => {
  const dir = tmp('state');
  const shop = product();
  try {
    /** @type {ReturnType<typeof seen>[]} */
    const during = [];
    const gh = limitedGh(2, () => during.push(seen(snapshotOf(standingStops(dir)), shop)));
    const env = { ...process.env, RT_TRAIN: '#3' };
    const refreshed = /** @type {number[]} */ ([]);
    const onLimit = (/** @type {NodeJS.ProcessEnv} */ e, /** @type {any} */ o) => limitStop(e, { ...o, dir, now: gh.now, tool: 'train-board.mjs', refresh: () => refreshed.push(during.length) });
    assert.equal(ghRun(['project', 'item-list', '4'], { ...gh, env, waits: [30_000, 60_000], onLimit }), 'answer');
    assert.equal(during.length, 2, 'two sleeps');
    assert.deepEqual(refreshed, [0], 'the snapshot is asked for once, before the first sleep, never by the sleeping tool');
    for (const v of during) {
      assert.match(v.line, /👉 your call$/);
      assert.equal(v.badge, 'WAITS FOR YOU');
      assert.match(v.tip, /^Waits for you: GitHub's secondary limit holds train-board\.mjs · nothing to run: train-board\.mjs tries again by itself/);
      assert.ok(v.pane.includes("GitHub's secondary limit holds train-board.mjs"), v.pane);
    }
    const arrived = [{ ...TRAINS[0], state: 'arrived' }];
    const closing = limitedGh(1, () => during.push(seen(snapshotOf(standingStops(dir), [], arrived), shop)));
    ghRun(['project', 'item-list', '4'], { ...closing, env, waits: [30_000], onLimit });
    assert.match(during[2].line, /#3 .*👉 your call$/, 'an arrived train the line would read idle');
    assert.equal(during[2].badge, 'ARRIVED');
    assert.match(during[2].tip, /^Waits for you: GitHub's secondary limit holds train-board\.mjs/);
  } finally {
    for (const d of [dir, shop]) fs.rmSync(d, { recursive: true, force: true });
  }
});

// protects: [2288-36267f] a stop that never said which limit or until when, or one wait shown twice
test('[2288-36267f] a waiting call stands as one stop that names the limit and its reset, gone on the answer and on the failure', () => {
  const dir = tmp('kind');
  try {
    const reset = Date.parse('2026-12-09T10:44:00.000Z') / 1000;
    const graphql = { limit: 5000, remaining: 3348, reset };
    const shown = /** @type {any[]} */ ([]);
    const onLimit = (/** @type {NodeJS.ProcessEnv} */ e, /** @type {any} */ o) => limitStop(e, { ...o, dir, now: gh.now, tool: 'signal.mjs' });
    const during = () => {
      shown.push(snapshotOf(standingStops(dir)).status.waiting.map((w) => [w.kind, w.what, w.since]));
      graphql.remaining = 0;
    };
    let gh = limitedGh(3, during);
    const run = (/** @type {string} */ _, /** @type {string[]} */ argv) => (argv[1] === 'rate_limit' ? JSON.stringify({ resources: { graphql } }) : gh.run());
    assert.equal(ghRun(['project', 'item-list', '4'], { ...gh, run, probe: true, waits: [30_000, 30_000, 30_000], onLimit }), 'answer');
    const spent = [['limit', 'the hourly GraphQL budget holds signal.mjs until 10:44 UTC', AT]];
    assert.deepEqual(shown, [[['limit', "GitHub's secondary limit holds signal.mjs", AT]], spent, spent], 'one stop, its words the limit now, its since the wait began');
    assert.deepEqual(standingStops(dir), [], 'gone on the answer');

    gh = limitedGh(9, during);
    assert.throws(() => ghRun(['project', 'item-list', '4'], { ...gh, run, probe: true, waits: [30_000], onLimit }), /Command failed/);
    assert.deepEqual([shown.length, standingStops(dir)], [4, []], 'and on the failure');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: [2307-e0df26] the views keeping quiet because no push channel was on
test('[2307-e0df26] with pushes off, every stop still shows: the views read the snapshot, never the push', () => {
  const dir = tmp('state');
  const told = tmp('told');
  const shop = product();
  try {
    laneBlock(['--train', '3', '--refused', 'npm install'], { dir, after: () => {} });
    const snap = snapshotOf(standingStops(dir), [TRIP]);
    const sent = /** @type {(string | null)[]} */ ([]);
    decide(snap, { dir: told, send: () => (sent.push('off'), null), now: () => NOW });
    assert.ok(sent.length > 0, 'a push was asked for and no channel took it');
    assert.equal(snap.status.waiting.length, 2);
    const v = seen(snap, shop);
    assert.match(v.line, /👉 your call$/);
    assert.equal(v.badge, 'WAITS FOR YOU');
    assert.ok(v.pane.includes('"children":"Waits for you"'));

    const limited = tmp('limited');
    recordStop({ kind: 'limit', deployment: null, train: 3, car: null, tool: 'train-board.mjs', what: "GitHub's rate limit holds train-board.mjs", since: AT, action: 'nothing to run', pid: process.pid }, { dir: limited });
    const limit = snapshotOf(standingStops(limited));
    const pushed = /** @type {string[]} */ ([]);
    decide(limit, { dir: fs.mkdtempSync(path.join(told, 'limit-')), send: (m) => (pushed.push(m), true), now: () => NOW });
    fs.rmSync(limited, { recursive: true, force: true });
    assert.deepEqual(pushed, [], 'a GitHub limit clears by itself: no push until it has lasted');
    assert.match(seen(limit, shop).line, /👉 your call$/, 'and the views show it all the same');
  } finally {
    for (const d of [dir, told, shop]) fs.rmSync(d, { recursive: true, force: true });
  }
});

// protects: [2307-dd6d25] a stop gone by itself still read as standing, or one standing forever after its process died
test('[2307-dd6d25] a stop that clears leaves all three: cleared, a GitHub answer, a GitHub failure, a dead process, a newer hand-back', () => {
  const dir = tmp('state');
  const shop = product();
  try {
    const none = () => quiet(seen(snapshotOf(standingStops(dir)), shop), 'nothing stands');
    laneBlock(['--train', '3', '--refused', 'npm install'], { dir, after: () => {} });
    const refreshed = /** @type {string[]} */ ([]);
    assert.deepEqual(JSON.parse(String(laneBlock(['--train', '3', '--clear'], { dir, after: () => refreshed.push('now') }).out)), { cleared: ['refused-3-train'] });
    assert.deepEqual(refreshed, ['now'], 'the recovery rewrites the snapshot at once');
    none();

    const onLimit = (/** @type {NodeJS.ProcessEnv} */ e) => limitStop(e, { dir, tool: 'train-board.mjs' });
    const answered = limitedGh(1);
    ghRun(['project', 'item-list', '4'], { ...answered, waits: [30_000], onLimit });
    none();
    const failing = limitedGh(9, () => assert.equal(standingStops(dir).length, 1));
    assert.throws(() => ghRun(['project', 'item-list', '4'], { ...failing, waits: [30_000, 60_000], onLimit }), /Command failed/);
    none();

    const dead = spawnSync(process.execPath, ['-e', '']).pid;
    recordStop({ kind: 'limit', deployment: null, train: 3, car: null, tool: 'train-board.mjs', what: "GitHub's rate limit holds train-board.mjs", since: AT, action: 'nothing to run', pid: dead }, { dir });
    none();
    assert.deepEqual(fs.readdirSync(path.join(dir, STOPS_DIR)), [], "a dead process's stop is removed at the read");

    laneBlock(['--train', '3', '--car', '7', '--block', 'npm install refused'], { dir, now: new Date(AT), after: () => {} });
    const handed = snapshotOf(standingStops(dir));
    handed.status.trains[0].cars = [{ car: 7, state: 'in_progress', hand_back: { at: '2026-12-09T23:00:00.000Z' } }];
    const carried = build(null, { by: 'heartbeat', at: AT, repo: REPO, deployment: null, rowsAt: null, journalError: 'offline', dispatcher: null, beats: {}, lanes: {}, versions: null, closeoutReviewers: null, systemName: 'Shop', inbox: null, status: { rows: null, error: null, carried: true }, previous: handed.status ? { status: handed.status } : null, stops: standingStops(dir) });
    assert.deepEqual(carried.status.waiting, [], 'a newer hand-back says the car now; a carried stop is never kept');
    laneBlock(['--train', '3', '--car', '7', '--block', 'blocked again in the rework'], { dir, now: new Date('2026-12-10T08:00:00.000Z'), after: () => {} });
    const again = build(null, { by: 'heartbeat', at: AT, repo: REPO, deployment: null, rowsAt: null, journalError: 'offline', dispatcher: null, beats: {}, lanes: {}, versions: null, closeoutReviewers: null, systemName: 'Shop', inbox: null, status: { rows: null, error: null, carried: true }, previous: { status: handed.status }, stops: standingStops(dir) });
    assert.deepEqual(again.status.waiting.map((w) => [w.what, w.since]), [['blocked again in the rework', '2026-12-10T08:00:00.000Z']], 'a block after the hand-back is a new stop, never hidden by the one it ended');
  } finally {
    for (const d of [dir, shop]) fs.rmSync(d, { recursive: true, force: true });
  }
});
