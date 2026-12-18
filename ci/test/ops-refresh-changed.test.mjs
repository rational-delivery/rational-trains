import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { lineView } from '../../train/ops/core/model.mjs';
import { bounded, CALLS_AT_ONCE, heavyPlan, refreshHeavy, refreshQuick } from '../../train/ops/core/refresh.mjs';

const NOW = Date.parse('2026-11-19T12:00:00Z');
const BOARD = { calls: { board: { ok: true } }, heavy_at: new Date(NOW - 60_000).toISOString() };

// protects: a full or ageing refresh that drops the trains that moved, so an arrived train keeps its old figures (#1372, C5)
test('#1372 every full plan keeps the trains that moved, and the heavy read rereads their figures', async () => {
  const plans = [
    heavyPlan({ prev: BOARD, mode: 'full', changed: [9], now: NOW }),
    heavyPlan({ prev: null, mode: 'auto', changed: [9], now: NOW }),
    heavyPlan({ prev: { ...BOARD, heavy_at: null }, mode: 'auto', changed: [9], now: NOW }),
  ];
  assert.deepEqual(plans.map((p) => [p.all, p.trains]), [[true, [9]], [true, [9]], [true, [9]]]);

  const asked = [];
  const callTool = async (name, args) => {
    asked.push(args?.train ? `${name}#${args.train}` : name);
    if (name === 'train_figures') return { ok: true, ms: 1, data: { board: { trains: [] }, ride_check: { rungs: [] }, cost_per_car: { cars: [] }, review_yield: { reviewers: ['after arrival'] }, railgun: { trains: [] }, car_facts: { cars: [] } } };
    return { ok: true, ms: 1, data: {} };
  };
  const status = { ok: true, data: { status: { trains: [{ train: 9, state: 'arrived', version: '0.9.0', cars: [] }] } } };
  const raw = { calls: { status, train_quality: { 9: { review_yield: { ok: true, data: { reviewers: ['before arrival'] } } } } }, heavy_due: plans[0] };
  const patch = await refreshHeavy(callTool, raw, { now: NOW });
  assert.ok(asked.includes('train_figures#9'), asked.join(' '));
  assert.deepEqual(patch.calls.train_quality[9].review_yield.data.reviewers, ['after arrival']);
});

const BOARD_TRAINS = [{ train: 8, state: 'arrived', version: '0.9.0', cars: [{ car: 81 }] }, { train: 7, state: 'closed', version: '0.8.9', cars: [{ car: 71 }] }];

/** A journal of `store` whose calls each take a moment, recording the order they start in, the parts handed over and the most at once. */
function timedJournal(store) {
  const seen = { started: [], parts: [], most: 0, running: 0 };
  const callTool = async (name, args) => {
    seen.started.push(args?.train ? `${name}#${args.train}` : name);
    seen.running += 1;
    seen.most = Math.max(seen.most, seen.running);
    await new Promise((res) => setTimeout(res, name === 'scorecard' ? 15 : 2));
    seen.running -= 1;
    if (name === 'train_figures') return { ok: true, ms: 1, data: { board: { trains: [] }, ride_check: { rungs: [] }, cost_per_car: { cars: [] }, review_yield: { reviewers: [] }, railgun: { trains: [] }, car_facts: { cars: [] } } };
    return { ok: true, ms: 1, data: { journal: { store }, trains: name === 'board' ? BOARD_TRAINS : [] } };
  };
  const status = { ok: true, data: { status: { trains: [{ train: 9, state: 'running', version: '0.9.1', cars: [] }, { train: 8, state: 'arrived', version: '0.9.0', cars: [] }] } } };
  return { seen, callTool, raw: { calls: { status, train_quality: {} }, heavy_due: { all: true, trains: [], why: 'none yet' } } };
}

// protects: the first screen waiting minutes behind the slowest journal reads, and SQLite calls timing out queued behind each other (#1408)
test('#1408 the first screen first: health, notifications and board handed over as they land, the slowest last; side by side only on BigQuery', async () => {
  const lite = timedJournal('sqlite');
  const patch = await refreshHeavy(lite.callTool, lite.raw, { now: NOW, onPart: (p) => lite.seen.parts.push(Object.keys(p.calls).join()) });
  assert.deepEqual(lite.seen.started.slice(0, 3), ['health', 'notifications', 'board']);
  assert.deepEqual(lite.seen.started.slice(-9), ['findings#9', 'train_figures#9', 'cost_per_car#7', 'review_yield#8', 'review_yield#7', 'railgun', 'railgun', 'review_yield', 'scorecard'], "the slow ones after every quick per-train read and the board's trend reads");
  assert.deepEqual([lite.seen.most, lite.seen.parts.length, lite.seen.parts.slice(0, 3)], [1, 12, ['health', 'notifications', 'board']]);
  assert.ok(patch.calls.board.ok && patch.calls.train_quality[9] && patch.calls.yield_by_train[8] && patch.calls.yield_by_train[7] && patch.calls.costs_by_train[7] && patch.heavy_at);
  const big = timedJournal('bigquery');
  const same = await refreshHeavy(big.callTool, big.raw, { now: NOW });
  assert.deepEqual([big.seen.most, big.seen.started[0], big.seen.started.length], [CALLS_AT_ONCE, 'health', lite.seen.started.length]);
  assert.deepEqual(Object.keys(same.calls).sort(), Object.keys(patch.calls).sort());
});

const FIXTURE = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/ops/raw.json'), 'utf8'));
const PANE_LIKE = { tools: ['status', 'depot', 'health', 'board'], shown: () => 9103 };

// protects: [2422-ab2478] an excluded read kept from an older record, shown as pending, or asked by a selection's full refresh
test('[2422-ab2478] a selection holds for the reads, the kept and pending calls and the plan; an unknown shown train reads no figures', async () => {
  const asked = [];
  const call = async (name, args = {}) => {
    asked.push(args.train == null ? name : `${name}#${args.train}`);
    if (name === 'train_figures') return { ok: true, ms: 1, data: { board: { trains: [] }, ride_check: { rungs: [] }, cost_per_car: { cars: [] }, review_yield: { reviewers: [] }, railgun: { trains: [] }, car_facts: { cars: [] } } };
    return FIXTURE.calls[name]?.ok ? FIXTURE.calls[name] : { ok: true, ms: 1, data: { rungs: [], findings: [] } };
  };
  const raw = await refreshQuick(call, FIXTURE, { mode: 'full', now: NOW, reads: PANE_LIKE });
  assert.deepEqual(asked, ['status', 'depot']);
  assert.deepEqual(Object.keys(raw.calls).filter((k) => 'ok' in raw.calls[k]).sort(), ['board', 'depot', 'health', 'status'], 'nothing excluded kept from the record before');
  assert.deepEqual(raw.heavy_due.reads, { tools: PANE_LIKE.tools, trains: [9103] });
  const fresh = await refreshQuick(call, null, { now: NOW, reads: PANE_LIKE });
  assert.deepEqual(lineView(fresh).meta.pending.sort(), ['board', 'health'], 'only a selected read waits');
  asked.length = 0;
  await refreshHeavy(call, raw, { now: NOW });
  assert.deepEqual(asked.sort(), ['board', 'findings#9103', 'health', 'ride_check#9102', 'train_figures#9103']);

  asked.length = 0;
  const none = await refreshQuick(call, null, { now: NOW, reads: { ...PANE_LIKE, shown: () => null } });
  await refreshHeavy(call, none, { now: NOW });
  assert.deepEqual(asked.sort(), ['board', 'depot', 'health', 'ride_check#9102', 'status'], 'no train shown, no figures');
});

// protects: a bound that starts more than it allows, or loses the order a job was asked in
test('#1408 bounded: at most the limit at once, in the order asked, wider once widened', async () => {
  const slot = bounded(1);
  const order = [];
  let running = 0;
  let most = 0;
  const job = (n) => slot(async () => {
    running += 1;
    most = Math.max(most, running);
    await new Promise((res) => setTimeout(res, 2));
    order.push(n);
    running -= 1;
    if (n === 1) slot.widen(3);
  });
  await Promise.all([1, 2, 3, 4, 5, 6].map(job));
  assert.deepEqual([order[0], most], [1, 3]);
  assert.deepEqual([...order].sort(), [1, 2, 3, 4, 5, 6]);
});
