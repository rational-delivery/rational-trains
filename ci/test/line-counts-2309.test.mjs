// Imported first: the made-up names, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { validateSnapshot } from '../../lib/status-schema.mjs';
import { linksView, trainPane } from '../../hooks/train-pane.mjs';
import { hubView } from '../../hooks/ui-kit.mjs';
import { allViews } from '../../train/ops/core/model.mjs';
import { OBSERVED_FILE, observationOf, refreshAfter } from '../../train/plan-digest.mjs';
import { build } from '../../train/snapshot.mjs';
import { membersOf, readBoard } from '../../train/status/board-view.mjs';
import { bandOf, linesOf } from '../../train/watch/trains-line.mjs';

process.env.TZ = 'UTC';
const TICK = '2026-12-09T10:04:00.000Z';
const AT = '2026-12-09T10:10:00.000Z';
const NOW = new Date('2026-12-09T10:11:00.000Z');
const VERSIONS = { rt: '0.8.7', main: { version: '0.1.3.0', sha: '4ad0e555' }, dispatcher: { installed: true, version: '0.1.3.0', behind: 0, minutes: [4, 24, 44] }, train: null };
const STALE_GO = 'red: G. the go is stale: the plan changed since it was given';
const E = new Proxy({}, { get: (_, type) => (/** @type {any} */ props) => ({ type, props }) });

/** @param {string} train @param {string} state */
const trainRow = (train, state) => ({ train_issue: train, state, state_at: '2026-12-09T09:00:00.000Z', kind: null, short_name: 'First', version: '0.1.0' });
/** @param {string} train @param {[string, string][]} inputs */
const inputRows = (train, inputs) => inputs.map(([input, value]) => ({ train_issue: train, input, value, said_at: AT }));

/** @param {{ trains: any[], inputs?: any[], cars?: any[], handbacks?: any[], steps?: any[], gates?: any[], dispatcher?: any, observed?: any, paused?: any, previous?: any, versions?: any }} o */
function snapshotOf({ trains, inputs = [], cars = [], handbacks = [], steps = [], gates = [], dispatcher = null, observed = null, paused = null, previous = null, versions = VERSIONS }) {
  const rows = { cars, reviews: [], tests: [], costs: [], steps, gates, handbacks, roles: [], events: [], inputs, trains };
  return build({ trains }, /** @type {any} */ ({ by: dispatcher ? 'dispatcher' : 'reader', at: dispatcher?.at ?? AT, repo: REPO, deployment: null, rowsAt: AT, journalError: null, dispatcher, observed, paused, beats: {}, lanes: {}, versions, closeoutReviewers: null, systemName: 'Shop', inbox: { rows: [], at: AT, error: null }, inputsAt: AT, inputsReadAt: AT, status: { rows, error: null }, previous }));
}

function product() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'counts-2309-'));
  fs.mkdirSync(path.join(dir, '.git'));
  fs.writeFileSync(path.join(dir, 'rational-trains.env'), 'RT_SYSTEM_NAME=Shop\n');
  return dir;
}
const SHOP = product();

/** The status line, the band and the pane of one snapshot. @param {any} snap */
function seen(snap) {
  const [row] = linesOf([snap], NOW);
  const band = bandOf(path.join(SHOP, 'src'), [{ key: '', snap }], NOW);
  const views = allViews({ fetched_at: AT, calls: { status: { ok: true, data: { status: snap.status, snapshot: { at: snap.at } } } } });
  const pane = JSON.stringify(trainPane({ plugin: { root: '/p' } }, E, { views, cols: 100, now: NOW.getTime(), error: null, hub: hubView(), links: linksView() }));
  return { line: row?.line ?? '', band, pane };
}

// protects: [2309-49027a] a draft with every go box ticked read `idle · last #3`, as if nothing were formed
test('[2309-49027a] a draft with every go box ticked reads GO GIVEN on the line and the band, never idle; one unticked still waits for the go', () => {
  const given = seen(snapshotOf({ trains: [trainRow('5', 'draft')], inputs: inputRows('5', [['go', 'xxx']]) }));
  assert.match(given.line, /#5 .*GO GIVEN( · not ready yet)?$/);
  assert.doesNotMatch(given.line, /idle/);
  assert.deepEqual([given.band?.badge.text, given.band?.where], ['DRAFT', 'GO GIVEN · not ready yet']);
  const open = seen(snapshotOf({ trains: [trainRow('5', 'draft')], inputs: inputRows('5', [['go', 'xx-']]) }));
  assert.match(open.line, /👉 (waits for )?your go$/);
});

// protects: [2309-cb369c] the signal's tick shape: a move's observation read wrong would name no train or no condition
test('[2309-cb369c] a move to ready observes the signal in the dispatcher\'s shape, and keeps it in the state folder', async () => {
  const seenNow = observationOf({ outcome: 'red', train: 5, line: `#5 🔴 ${STALE_GO}` }, new Date(AT));
  assert.deepEqual(seenNow, { at: AT, train: 5, light: '🔴', reason: STALE_GO });
  const idle = observationOf({ outcome: 'idle', train: null, line: 'idle: no ready train' }, new Date(AT));
  assert.deepEqual([idle.train, idle.light, idle.reason], [null, 'idle', 'idle: no ready train']);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'observed-2309-'));
  /** @type {string[]} */
  const said = [];
  const order = /** @type {string[]} */ ([]);
  await refreshAfter(5, 'ready', { go: () => (order.push('go'), 'given'), observe: () => (order.push('observe'), seenNow), dir, snapshot: async () => (order.push('snapshot'), null), say: (l) => said.push(l) })();
  assert.deepEqual(order, ['go', 'observe', 'snapshot']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, OBSERVED_FILE), 'utf8')), seenNow);
  await refreshAfter(5, 'running', { go: () => 'x', observe: () => assert.fail('only a move to ready observes'), dir, snapshot: async () => null, say: () => {} })();
  const unread = 'not read from GitHub into the journal now (a tick has held the tick lock for 60 s, and reads it itself): the next tick reads it';
  await refreshAfter(5, 'ready', { go: () => unread, observe: () => assert.fail('a go not read is never observed'), dir, snapshot: async () => null, say: () => {} })();
  assert.equal(fs.existsSync(path.join(dir, OBSERVED_FILE)), false, 'and an older observation goes');
});

// protects: [2309-cb369c] `❔ signal unread` after --set-state ready, a stale go hidden until the next tick, and an observation taken for a tick
test('[2309-cb369c] after --set-state ready the snapshot carries the fresh verdict at once, its tick untouched; a later tick supersedes it', () => {
  const trains = [trainRow('5', 'ready')];
  const inputs = inputRows('5', [['go', 'xxx']]);
  const ticked = snapshotOf({ trains, inputs, dispatcher: { at: TICK, train: 5, light: '🟢', reason: 'green: First may start', line: 'tick', ok: true } });
  const before = seen(ticked);
  const observed = snapshotOf({ trains, inputs, observed: { at: AT, train: 5, light: '🔴', reason: STALE_GO }, previous: ticked });
  assert.deepEqual(validateSnapshot(observed), []);
  assert.deepEqual(observed.last_tick, ticked.last_tick, "an observation never moves the dispatcher's tick");
  const sig = observed.status.signal;
  assert.deepEqual([sig.outcome, sig.first?.id, sig.observed, sig.last_tick, sig.next_tick, sig.silent_after], ['red', 'G', true, TICK, ticked.status.signal.next_tick, ticked.status.signal.silent_after]);
  const after = seen(observed);
  assert.notEqual(after.line, before.line);
  assert.match(after.line, /👉 (waits for )?your go$/);
  assert.doesNotMatch(after.line, /unread/);
  assert.equal(after.band?.badge.text, 'WAITS FOR YOU');
  assert.ok(after.pane.includes("the signal's first red, G"), 'the pane reads it as fresh');

  const carried = snapshotOf({ trains, inputs, observed: { at: AT, train: 5, light: '🔴', reason: STALE_GO }, previous: observed });
  assert.equal(carried.status.signal.observed, true, 'a heartbeat carries it');
  const next = snapshotOf({ trains, inputs, observed: { at: AT, train: 5, light: '🔴', reason: STALE_GO }, previous: observed, dispatcher: { at: '2026-12-09T10:24:00.000Z', train: 5, light: '🔴', reason: STALE_GO, line: 'tick', ok: true } });
  assert.equal(next.status.signal.observed, undefined, "the next tick's reading is the tick's");

  const first = snapshotOf({ trains, inputs, observed: { at: AT, train: 5, light: '🔴', reason: STALE_GO } });
  assert.deepEqual(validateSnapshot(first), []);
  assert.deepEqual([first.last_tick, first.status.signal.last_tick, first.status.signal.observed], [null, null, true], 'an observation before any tick');
  assert.match(seen(first).line, /👉 (waits for )?your go$/);
  const paused = snapshotOf({ trains, inputs, observed: { at: AT, train: 5, light: '🟢', reason: 'green: First may start' }, previous: ticked, paused: 'owner' });
  assert.equal(paused.status.signal.observed, undefined, 'a paused dispatcher starts nothing: its observation is no fresh reading');
  assert.doesNotMatch(seen(paused).line, /starts/);
  const older = structuredClone(ticked);
  older.status.signal = { ...older.status.signal, at: '2026-12-09T09:44:00.000Z' };
  assert.match(seen(older).line, /❔ (signal )?unread$/, "an older snapshot's reading not of its tick stays unread");
});

const RUNNING = [trainRow('3', 'running')];
const PRS = [
  { pr: 101, car_issue: 1, train_issue: 3, state: 'MERGED', branch: 'feat/1-a', opened_at: '2026-12-09T09:10:00.000Z', merged_at: '2026-12-09T09:40:00.000Z' },
  { pr: 102, car_issue: 2, train_issue: 3, state: 'OPEN', branch: 'feat/2-b', opened_at: '2026-12-09T09:20:00.000Z', merged_at: null },
  { pr: 115, car_issue: 15, train_issue: 3, state: 'OPEN', branch: 'fix/15-c', opened_at: '2026-12-09T09:30:00.000Z', merged_at: null },
];
const STOPPED = [{ event_id: 'hb-115', pr: 115, ts: '2026-12-09T09:50:00.000Z', detail: 'blocked: the release queue stopped it at start' }];
/** @param {string | null} subs @param {{ steps?: any[], gates?: any[] }} [more] */
const rideOf = (subs, more = {}) => snapshotOf({ ...more, trains: RUNNING, cars: PRS, handbacks: STOPPED, inputs: inputRows('3', [['roster', '1 2'], ['car:15:effort', 'medium'], ...(/** @type {[string, string][]} */ (subs == null ? [] : [['subs', subs]]))]) });

// protects: [2309-c50c18] the pane's `2/3` and `STOPPED #15 … the release queue stopped it at start` for a car detached from the train
test('[2309-c50c18] a car the tracker read detached leaves the count, its waits, the line, the band and the pane, its PR and settings aside', () => {
  const detached = rideOf('1 2');
  assert.deepEqual(validateSnapshot(detached), []);
  assert.deepEqual(detached.status.trains[0].cars.map((/** @type {any} */ c) => c.car), [1, 2]);
  assert.deepEqual(detached.status.waiting, []);
  assert.deepEqual(detached.status.costs.cars.map((/** @type {any} */ c) => c.car), [1, 2]);
  const v = seen(detached);
  assert.match(v.line, /1\/2$/);
  assert.equal(v.band?.badge.text, 'RUNNING');
  assert.ok(!v.pane.includes('#15'), 'the pane names no detached car');

  const unread = rideOf(null);
  assert.deepEqual(unread.status.trains[0].cars.map((/** @type {any} */ c) => c.car), [1, 2, 15], 'sub-issues not read leave every car in');
  assert.deepEqual(unread.status.waiting.map((/** @type {any} */ w) => [w.kind, w.car]), [['blocked', 15]]);
  assert.match(seen(unread).line, /❌ (car #15 blocked|#15)$/);
  assert.deepEqual(rideOf('none').status.trains[0].cars.map((/** @type {any} */ c) => c.car), [], '`subs: none` on a riding train: no car is attached');
  const leftInPlan = snapshotOf({ trains: RUNNING, cars: PRS, handbacks: STOPPED, inputs: inputRows('3', [['roster', '1 2 15'], ['subs', '1 2']]) });
  assert.deepEqual([leftInPlan.status.trains[0].cars.map((/** @type {any} */ c) => c.car), leftInPlan.status.waiting], [[1, 2], []], 'a plan row left behind keeps no detached car');
});

const MERGE = { step_id: '3:m1', train_issue: '3', status: 'open', title: "Merge PR #115 of #15: waits for the owner's merge", ts: '2026-12-09T09:55:00.000Z', issue: 3, ordinal: 1, kind: 'decision', blocks: null };
const GATE = { train_issue: '3', verdict: 'STOP', reason: 'over the cap', car_issue: '15', recorded_at: '2026-12-09T09:56:00.000Z' };

// protects: [2309-c50c18] a detached car's parked merge or gate STOP still holding the line, the band and the pane
test("[2309-c50c18] a detached car's parked merge and gate run leave the train's waits and its gate; an attached car's stay", () => {
  const detached = rideOf('1 2', { steps: [MERGE], gates: [GATE] });
  assert.deepEqual(detached.status.waiting, []);
  assert.equal(detached.status.trains[0].gate, null);
  const v = seen(detached);
  assert.match(v.line, /1\/2$/);
  assert.equal(v.band?.badge.text, 'RUNNING');
  const attached = rideOf('1 2 15', { steps: [MERGE], gates: [GATE] });
  assert.deepEqual(attached.status.waiting.map((/** @type {any} */ w) => [w.kind, w.car]).sort(), [['blocked', 15], ['merge', 15]]);
  assert.equal(attached.status.trains[0].gate?.car, 15);
});

// protects: [2309-c50c18] the board's cards keeping a detached car, or dropping a draft's planned cars before they are attached
test('[2309-c50c18] the board reads the same members: a detached car leaves its cards, a planned car before attachment stays', async () => {
  assert.deepEqual(membersOf({ roster: [7, 8], named: [], subs: [], state: 'draft' }), [7, 8], "a draft's planned cars, none attached yet");
  assert.deepEqual(membersOf({ roster: [7, 8], named: [], subs: [7], state: 'ready' }), [7, 8], 'a ready train keeps a planned car not yet attached');
  assert.deepEqual(membersOf({ roster: [7, 8], named: [], subs: [7], state: 'running' }), [7], 'a riding one does not');
  assert.deepEqual(membersOf({ roster: [], named: [9], subs: null, state: 'running' }), [9], 'membership not read');
  const inputs = inputRows('3', [['roster', '1 2'], ['car:15:effort', 'medium'], ['subs', '1 2']]);
  /** @type {Record<string, any[]>} */
  const views = { trains_latest: [{ train_issue: 3, state: 'running', kind: null, short_name: 'First', version: '0.1.0' }], v_trains: [], trains: [], cars_latest: PRS, train_inputs: inputs, review_runs_latest: [], test_runs_cars: [], car_events_latest: [], car_costs_latest: [] };
  /** @type {import('../../train/status/board-view.mjs').AskAll} */
  const askAll = async (reads) => ({ journal: { read: reads.map(([view]) => view) }, rows: reads.map(([view]) => views[view] ?? []) });
  const board = await readBoard({ askAll, train: 3, status: rideOf('1 2').status, why: null });
  assert.deepEqual(board.trains[0].cars.map((/** @type {any} */ c) => c.car), [1, 2]);
});
