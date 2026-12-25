// The finished trains in the Factory Center (#1517): closed ones in Trends, the model trends and the Dispatcher, the running train apart.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import '../../lib/test-names.mjs';
import { vnum } from '../../train/ops/core/base.mjs';
import { lineView } from '../../train/ops/core/model.mjs';
import { currentRun, qualityTrends, qualityView, reviewerTrends } from '../../train/ops/core/quality.mjs';
import { refresh } from '../../train/ops/core/refresh.mjs';
import { readBoard } from '../../train/status/board-view.mjs';
import { FINISHED, isFinished } from '../../train/train-states.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const OPS = path.join(here, '../../train/ops');
const raw = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/ops/raw.json'), 'utf8'));

const CLOSED = Array.from({ length: 12 }, (_, i) => 9001 + i);
const closedCar = (n, filed) => ({ car: n * 10, prs: [n], state: 'merged', values: { Status: 'Done', 'Dev Time (min)': 10, Rounds: 2, 'Cost (USD)': 4 }, why: {}, ...(filed ? { known_issue_filed: filed } : {}) });
/** The fixture after the hand moves of 2026-11-21: twelve closed trains on the board alone, none in the status. */
function closedWorld({ arrive = false } = {}) {
  const w = structuredClone(raw);
  const filed = [{ stage: 'known_issue_filed', pr: 1, detail: 'train #9012 · SK1 · P3 · #77', at: null }, { stage: 'known_issue_filed', pr: 1, detail: 'train #9012 · SK2 · P3 · #78', at: null }];
  const rows = CLOSED.map((n, i) => ({ train: n, state: 'closed', version: `0.8.${i + 1}`, short_name: `Old ${n}`, kind: n === 9001 ? 'cart' : 'standard', cars: [closedCar(n, n === 9012 ? filed : n === 9011 ? null : [])] }));
  const ofStatus = new Map(w.calls.status.data.status.trains.map((t) => [t.train, t]));
  for (const b of w.calls.board.data.trains) Object.assign(b, { version: ofStatus.get(b.train)?.version ?? null, short_name: ofStatus.get(b.train)?.short_name ?? null, kind: 'standard' });
  w.calls.board.data.trains.push(...rows);
  w.calls.yield_by_train[9012] = { ok: true, data: { reviewers: [{ reviewer: 'sonnet', model: 'm', reviews: 2, verified_real: 1, verified_false: 0, cost_usd: 1, cost_per_real: 1 }] } };
  if (arrive) w.calls.status.data.status.trains.find((t) => t.train === 9103).state = 'arrived';
  return w;
}

// protects: Trends drawing one bar once finished trains are closed, or a closed train drawn as #N with no version (#1517)
test('#1517 trends read the last ten finished trains, closed ones by their board identity, then the running train apart', () => {
  const w = closedWorld();
  const trends = qualityTrends(w);
  const done = trends[0].points.filter((p) => !p.running);
  assert.deepEqual(done.map((p) => p.version), ['0.8.4', '0.8.5', '0.8.6', '0.8.7', '0.8.8', '0.8.9', '0.8.10', '0.8.11', '0.8.12', '0.9.1'], 'the carts #9001 and #9102 left out (#1864)');
  const at = (key, n) => trends.find((s) => s.key === key).points.find((p) => p.n === n);
  assert.deepEqual([at('dev_per_car', 9012).v, at('backlog_per_car', 9012).v, at('backlog_per_car', 9011).v, at('backlog_per_car', 9010).v], [10, 2, null, 0], 'a closed backlog from its board events; unread is unknown, an empty read is 0');
  assert.equal(qualityView(w).trains.find((r) => r.n === 9001).icon, '🛒');
  const rt = reviewerTrends(w);
  assert.deepEqual(rt.trains.find((t) => t.n === 9012), { n: 9012, version: '0.8.12' }, 'the model trends cover a closed train');
});

// protects: a running train's partial figures read as a finished train's, or drawn twice once it arrives (#1517)
test('#1517 the running train: one ghost point per trend over its done cars, train totals null, a normal point once arrived', () => {
  const trends = qualityTrends(closedWorld());
  for (const s of trends) assert.equal(s.points.filter((p) => p.running).length, 1, s.key);
  const ghost = (key) => trends.find((s) => s.key === key).points.at(-1);
  assert.deepEqual([ghost('dev_per_car').v, ghost('dev_per_car').label, ghost('rounds_per_car').v], [30, '0.9.3 · running · 1/3', 1], 'per car over its one done car');
  for (const key of ['lead_h', 'lines_per_h', 'lines_per_train']) assert.deepEqual([ghost(key).v, ghost(key).partial], [null, 'still running'], key);
  const strip = currentRun(closedWorld(), trends);
  assert.deepEqual([strip.n, strip.done, strip.of, strip.figures.map((f) => f.key)], [9103, 1, 3, ['cost_per_car', 'dev_per_car', 'rounds_per_car']]);
  assert.deepEqual(strip.figures.find((f) => f.key === 'dev_per_car'), { key: 'dev_per_car', label: 'Dev time per car', unit: 'min', v: 30, median: 10, dir: '↑' }, "against the finished trains' median");
  const arrived = qualityTrends(closedWorld({ arrive: true }));
  assert.ok(arrived.every((s) => !s.points.some((p) => p.running) && s.points.filter((p) => p.n === 9103).length === 1), 'arrived: a normal point, once');
  assert.equal(currentRun(closedWorld({ arrive: true }), arrived), null, 'no running train, no strip');
});

// protects: a closed train missing from the Dispatcher's lists, or an arrived one listed twice (#1517)
test("#1517 the Dispatcher: arrived trains from the status, closed ones from the board newest first, none twice", () => {
  const w = closedWorld();
  w.calls.board.data.trains.find((b) => b.train === 9102).state = 'closed';
  const l = lineView(w);
  assert.deepEqual(l.arrived.map((t) => t.n), [9101, 9102]);
  assert.deepEqual(l.closed.slice(0, 3).map((t) => [t.n, t.version, t.state, t.name]), [[9012, '0.8.12', 'closed', 'Old 9012'], [9011, '0.8.11', 'closed', 'Old 9011'], [9010, '0.8.10', 'closed', 'Old 9010']]);
  assert.equal(l.closed.length, CLOSED.length, 'a train drawn in another list is never also closed');
  assert.deepEqual([l.closed[0].cars_done, l.closed[0].cars_total, l.closed.at(-1).icon], [1, 1, '🛒']);
  const page = fs.readFileSync(path.join(OPS, 'index.html'), 'utf8');
  assert.ok(page.includes('.st-closed{'), 'the closed chip');
});

// protects: the newest closed train, still in the status, drawn in no list of the Dispatcher (#1555)
test('#1555 a train closed in the status and on the board keeps its closed card', () => {
  const w = closedWorld();
  w.calls.status.data.status.trains.find((t) => t.train === 9102).state = 'closed';
  w.calls.board.data.trains.find((b) => b.train === 9102).state = 'closed';
  const l = lineView(w);
  assert.deepEqual([l.arrived.map((t) => t.n), l.closed[0].n, l.closed.length], [[9101], 9102, CLOSED.length + 1]);
});

// protects: the model trends summing reviews of trains they no longer draw (#1555)
test('#1555 the reviewer trends of eleven trains count the ten drawn ones alone', () => {
  const w = closedWorld();
  const row = (model) => ({ reviewer: 'kimi_agentic', model, reviews: 2, verified_real: 1, verified_false: 0, cost_usd: 1, cost_per_real: 1 });
  for (const n of CLOSED.slice(1)) w.calls.yield_by_train[n] = { ok: true, data: { reviewers: [row('k'), ...(n === 9002 ? [row('gone')] : [])] } };
  const rt = reviewerTrends(w);
  assert.equal(rt.trains.length, 10);
  const kimi = rt.reviewers.filter((r) => r.reviewer === 'kimi_agentic' && r.model !== 'model-k');
  assert.deepEqual(kimi.map((r) => [r.model, r.reviews, r.total_real]), [['k', 14, 7]], 'the seven drawn closed trains, none older');
});

// protects: a closed train read with no version, so it sorts first and draws as #N (#1517)
test("#1517 the board row carries its resolved identity, a range sorting by its newest end, and each car's filed known issues", async () => {
  const answers = [
    [[{ train_issue: 962, state: 'closed', kind: 'cart', short_name: 'Old one', version: null }], []],
    [[{ pr: 11, car_issue: 970, train_issue: 962, state: 'merged', version: '0.7.25', opened_at: '2026-10-01T10:00:00Z' }, { pr: 12, car_issue: 971, train_issue: 962, state: 'merged', version: '0.7.26', opened_at: '2026-10-02T10:00:00Z' }], []],
    [[]],
    [[], [], [{ event_id: 'e1', stage: 'known_issue_filed', pr: 11, ts: '2026-10-01T11:00:00Z', detail: 'train #962 · SK1 · P3 · #999' }], []],
  ];
  const askAll = async () => ({ journal: { read: [] }, rows: answers.shift() });
  const [b] = (await readBoard({ askAll, train: null, status: null, why: null })).trains;
  assert.deepEqual([b.version, b.short_name, b.kind], ['0.7.25–0.7.26', 'Old one', 'cart']);
  assert.ok(vnum(b.version) === vnum('0.7.26') && vnum(b.version) > vnum('0.7.25'));
  assert.deepEqual(b.cars.map((c) => c.known_issue_filed.map((e) => e.pr)), [[11], []]);
  assert.deepEqual(FINISHED, ['arrived', 'closed']);
  assert.deepEqual(['arrived', 'closed', 'running', null].map(isFinished), [true, true, false, false]);
});

// protects: a first full refresh reading the trends' details for the status's arrived trains only, never the closed ones (#1517)
test('#1517 a fresh full refresh picks the trend trains from the fresh board and reads their details', async () => {
  const w = closedWorld();
  const board = w.calls.board;
  const calls = [];
  const fake = async (name, args) => {
    calls.push(args?.train ? `${name}#${args.train}` : args?.trains ? `${name}:${args.trains.join(',')}` : name);
    if (name === 'board') return board;
    if (name === 'railgun' && args?.trains) return { ok: true, data: { trains: args.trains.map((n) => ({ train_issue: n })), cars: [] }, ms: 1 };
    if (name === 'cost_per_car' || name === 'review_yield') return { ok: true, data: { cars: [], reviewers: [] }, ms: 1 };
    return { ok: true, data: raw.calls[name]?.data ?? { rungs: [], verdict: 'x' }, ms: 1 };
  };
  const stale = { ok: true, data: { reviewers: [] } };
  const empty = { ...w, heavy_at: null, calls: { status: w.calls.status, ride_check: {}, costs_by_train: {}, train_quality: {}, rail_by_train: {}, yield_by_train: { 9001: stale } } };
  const next = await refresh(fake, empty, { mode: 'full' });
  const trend = calls.find((c) => c.startsWith('railgun:')).slice('railgun:'.length).split(',').map(Number);
  assert.deepEqual(trend, [9101, 9012, 9011, 9010, 9009, 9008, 9007, 9006, 9005, 9004], 'the carts #9001 and #9102, by the status, left out as the Trends leave them (#1864)');
  for (const n of [9012, 9005]) assert.ok(next.calls.yield_by_train[n]?.ok && next.calls.costs_by_train[n]?.ok && next.calls.rail_by_train[n]?.ok, `#${n}`);
  assert.deepEqual(Object.keys(next.calls.yield_by_train).map(Number).sort(), [...trend].sort(), 'the yields pruned to the trend trains (#1555)');
});
