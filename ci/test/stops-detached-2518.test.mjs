// Imported first: the made-up names, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { linksView, trainPane } from '../../hooks/train-pane.mjs';
import { hubView } from '../../hooks/ui-kit.mjs';
import { validateSnapshot } from '../../lib/status-schema.mjs';
import { recordStop, standingStops, stopWaits } from '../../lib/stops.mjs';
import { allViews } from '../../train/ops/core/model.mjs';
import { build } from '../../train/snapshot.mjs';
import { bandOf, linesOf } from '../../train/watch/trains-line.mjs';

const OLD = '2026-12-17T09:10:00.000Z';
const NEW = '2026-12-17T09:20:00.000Z';
const AT = '2026-12-17T09:25:00.000Z';
const NOW = new Date('2026-12-17T09:26:00.000Z');
const TRAINS = [{ train_issue: '3', state: 'running', state_at: '2026-12-17T09:00:00.000Z', kind: null, short_name: 'First', version: '0.1.0' }];
const PR = { pr: 107, car_issue: 7, train_issue: 3, state: 'OPEN', branch: 'fix/7-first', opened_at: OLD, merged_at: null };
const E = new Proxy({}, { get: (_, type) => (props) => ({ type, props }) });

const stopOf = (kind = 'blocked', since = NEW) => ({ kind, deployment: null, train: 3, car: 7, tool: null, what: 'the new attempt needs an owner decision', since, action: 'rule on the new attempt', pid: null });
const stateOf = (stops) => ({ by: 'heartbeat', at: AT, repo: REPO, deployment: null, rowsAt: AT, journalError: null, dispatcher: null, beats: {}, lanes: {}, versions: null, closeoutReviewers: null, systemName: 'Shop', inbox: { rows: [], at: AT, error: null }, inputsAt: AT, inputsReadAt: AT, previous: null, stops });

/** Real journal inputs: stale roster, settings and PR rows cannot keep a detached car attached. */
function snapshotOf(stops, { subs = '7 8', cars = [PR], handbacks = [] } = {}) {
  const inputs = [['roster', '7 8'], ['car:7:effort', 'medium'], ...(subs == null ? [] : [['subs', subs]])].map(([input, value]) => ({ train_issue: '3', input, value, said_at: AT }));
  const rows = { cars, reviews: [], tests: [], costs: [], steps: [], gates: [], handbacks, roles: [], events: [], inputs, trains: TRAINS };
  return build({ trains: TRAINS }, { ...stateOf(stops), status: { rows, error: null } });
}

function carry(previous, stops) {
  return build(null, { ...stateOf(stops), rowsAt: null, journalError: 'offline', inbox: null, status: { rows: null, error: 'offline', carried: true }, previous });
}

function fixture(t, stop = stopOf()) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stops-2518-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const shop = path.join(dir, 'shop');
  fs.mkdirSync(path.join(shop, '.git'), { recursive: true });
  fs.writeFileSync(path.join(shop, 'rational-trains.env'), 'RT_SYSTEM_NAME=Shop\n');
  recordStop(stop, { dir });
  return { dir, shop, stops: standingStops(dir) };
}

function seen(snap, shop) {
  const [row] = linesOf([snap], NOW);
  const band = bandOf(path.join(shop, 'src'), [{ key: '', snap }], NOW);
  const views = allViews({ fetched_at: AT, calls: { status: { ok: true, data: { status: snap.status, snapshot: { at: snap.at } } } } });
  const pane = JSON.stringify(trainPane({ plugin: { root: '/p' } }, E, { views, cols: 100, now: NOW.getTime(), error: null, hub: hubView(), links: linksView() }));
  return { line: row.line, band, pane };
}

const surfaces = {
  waiting: (snap) => assert.deepEqual(snap.status.waiting, []),
  line: (snap, shop) => assert.doesNotMatch(seen(snap, shop).line, /❌|car #7 blocked/),
  band: (snap, shop) => {
    const band = seen(snap, shop).band;
    assert.equal(band?.badge.text, 'RUNNING');
    assert.doesNotMatch(JSON.stringify(band), /the new attempt needs an owner decision|car #7 blocked/);
  },
  pane: (snap, shop) => assert.doesNotMatch(seen(snap, shop).pane, /#7|the new attempt needs an owner decision|"children":"Waits for you"/),
};

// protects: [2518-de7ac4] a detached car's recorded stop shows in no waiting list, pane, band or status line (C8 and C12).
for (const prState of ['OPEN', 'MERGED']) {
  for (const [surface, check] of Object.entries(surfaces)) {
    test(`[2518-de7ac4] detaching a car whose PR is ${prState} removes its recorded stop from the ${surface}`, (t) => {
      const { dir, shop, stops } = fixture(t);
      const cars = [{ ...PR, state: prState, merged_at: prState === 'MERGED' ? OLD : null }];
      const attached = snapshotOf(stops, { cars });
      assert.deepEqual(attached.status.waiting.map((w) => w.car), prState === 'OPEN' ? [7] : [], 'a merged car already ended its stop');
      const detached = snapshotOf(stops, { cars, subs: '8' });
      assert.deepEqual(validateSnapshot(detached), []);
      assert.deepEqual(detached.status.trains[0].cars.map((c) => c.car), [8], 'the tracker read car #7 detached');
      assert.equal(standingStops(dir).length, 1, 'the recorded stop still exists: membership determines whether it waits');
      check(detached, shop);
      check(carry(detached, standingStops(dir)), shop);
    });
  }
}

// protects: [2518-a11ead] a stop is kept when the train's membership is unread.
test('[2518-a11ead] unread sub-issues preserve a recorded stop on both fresh and carried snapshots', (t) => {
  const { shop, stops } = fixture(t);
  const unread = snapshotOf(stops, { subs: null });
  assert.equal(unread.status.trains[0].ride.sub_issues, null);
  for (const snap of [unread, carry(unread, stops)]) {
    assert.deepEqual(snap.status.waiting.map((w) => [w.kind, w.car, w.what, w.since]), [['blocked', 7, stops[0].what, NEW]]);
    const view = seen(snap, shop);
    assert.match(view.line, /❌/);
    assert.equal(view.band?.badge.text, 'CAR STOPPED');
    assert.ok(view.pane.includes(stops[0].what));
  }
  assert.equal(stopWaits(stops, [{ train: 3, state: 'running' }], 3).length, 1, 'no cars read is not a known empty membership');
});

// protects: [2518-c9ea5e] a newer stop's reason and time win over an older hand-back of the same car (C9).
for (const kind of ['blocked', 'refused']) {
  for (const carried of [false, true]) {
    test(`[2518-c9ea5e] a newer ${kind} stop replaces an older hand-back's reason and time (${carried ? 'carried' : 'fresh'})`, (t) => {
      const { stops } = fixture(t, stopOf(kind));
      const handbacks = [{ event_id: 'hb-107', pr: 107, ts: OLD, detail: 'blocked: the old attempt failed' }];
      if (kind === 'refused') handbacks.push({ event_id: 'hb-107:refused:0', pr: 107, ts: OLD, detail: 'the old command was refused' });
      const previous = snapshotOf([], { handbacks });
      assert.deepEqual(previous.status.waiting.map((w) => [w.kind, w.car, w.since]), [[kind, 7, OLD]], 'the older hand-back is a real wait');
      const snap = carried ? carry(previous, stops) : snapshotOf(stops, { handbacks });
      assert.deepEqual(validateSnapshot(snap), []);
      assert.deepEqual(snap.status.waiting.map((w) => [w.kind, w.train, w.car, w.what, w.since]), [[kind, 3, 7, stops[0].what, NEW]], 'one wait, with the newer reason and timestamp');
    });
  }
}

test('[2518-c9ea5e] a newer hand-back still supersedes an older recorded stop', (t) => {
  const { stops } = fixture(t, stopOf('blocked', OLD));
  const handbacks = [{ event_id: 'hb-new-107', pr: 107, ts: NEW, detail: 'blocked: the newest hand-back needs a decision' }];
  const fresh = snapshotOf(stops, { handbacks });
  for (const snap of [fresh, carry(fresh, stops)]) assert.deepEqual(snap.status.waiting.map((w) => [w.what, w.since]), [['the newest hand-back needs a decision', NEW]]);
});
