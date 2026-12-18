import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { carsChange, indexOf } from '../../train/ops/core/base.mjs';
import { carTable } from '../../train/ops/core/cars.mjs';
import { movedKeys } from '../../train/ops/core/diff.mjs';
import { allViews } from '../../train/ops/core/model.mjs';
import { changedTrains, refreshQuick } from '../../train/ops/core/refresh.mjs';
import { linksView, trainPane } from '../../hooks/train-pane.mjs';
import { hubView } from '../../hooks/ui-kit.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const FULL = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/ops/raw.json'), 'utf8'));
const NOW = Date.parse(FULL.fetched_at);
const E = Object.fromEntries(['Box', 'Text', 'Markdown', 'Link', 'Button', 'Code'].map((type) => [type, (props) => ({ type, props })]));
const nodesOf = (n) => (n == null || typeof n !== 'object' ? [] : Array.isArray(n) ? n.flatMap(nodesOf) : [n, ...nodesOf(n.props?.children)]);
const textOf = (tree) => nodesOf(tree).flatMap(({ props }) => [props?.children, props?.text, props?.label].filter((x) => typeof x === 'string')).join('\n');
const render = (raw) => textOf(trainPane({ plugin: { root: '/plugin' } }, E, { views: allViews(raw), cols: 100, now: NOW, error: null, hub: hubView(), links: linksView() }));
const fullTrains = () => structuredClone(FULL.calls.status.data.status.trains);
const newestOf = (cars) => cars.flatMap((c) => [c.workflow?.at, ...(c.moments ?? []).map((m) => m.at)]).filter(Boolean).sort().at(-1) ?? null;

/** The light head #2255 hands the pane: its totals, last activity and change identity, and a roster that throws when read. */
function headOnly(t, { heartbeat = true } = {}) {
  const { cars, heartbeat: beat, ...head } = structuredClone(t);
  const out = { ...head, ...(heartbeat && beat ? { heartbeat: beat } : {}), head_only: { done: cars.filter((c) => c.state === 'merged').length, total: cars.length, last_at: newestOf(cars), change: carsChange(cars) } };
  return Object.defineProperty(out, 'cars', { enumerable: false, get: () => assert.fail(`#${t.train}: an omitted roster was read`) });
}

/** The status MCP's quick tools, the status from `trains()` at each call; every heavy part kept from the fixture. */
const toolsOf = (trains) => async (name) => {
  if (name !== 'status') return FULL.calls[name] ?? { ok: false, error: 'not in the fixture', ms: 0 };
  const data = FULL.calls.status.data;
  return { ...FULL.calls.status, data: { ...data, status: { ...data.status, trains: trains() } } };
};

const only = (keep, mark) => (t) => (keep.includes(t.train) ? t : headOnly(t, mark?.[t.train]));

test('[2264-b0e486] a head-only train renders its head with its car totals, never zero cars, first and after two refreshes', async () => {
  const call = toolsOf(() => fullTrains().map(only([], { 9103: { heartbeat: false } })));
  const first = await refreshQuick(call, FULL, { now: NOW });
  const second = await refreshQuick(call, first, { now: NOW + 60_000 });
  const third = await refreshQuick(call, second, { now: NOW + 120_000 });
  for (const raw of [first, second, third]) {
    const views = allViews(raw);
    const head = views.line.running[0];
    assert.equal(head.n, 9103);
    assert.deepEqual([head.cars_done, head.cars_total, head.cars_unread, head.last_at], [1, 3, true, '2026-11-17T11:00:00.000Z']);
    assert.equal(head.liveness.at, '2026-11-17T11:00:00.000Z');
    assert.deepEqual(views.line.next.map((t) => [t.n, t.cars_done, t.cars_total]), [[9104, 0, 2]]);
    const text = render(raw);
    assert.match(text, /Cars 1\/3 merged · not read in this answer/);
    assert.doesNotMatch(text, /No cars in the plan yet/);
  }
  assert.deepEqual([second.changed, third.changed], [[], []], 'a head read again with the same cars has not moved');
  assert.deepEqual(movedKeys(allViews(second).details, allViews(third).details), []);
  const started = await refreshQuick(toolsOf(() => fullTrains().map((t) => headOnly(t.train === 9103 ? { ...t, cars: t.cars.map((c) => (c.car === 9128 ? { ...c, state: 'working' } : c)) } : t))), third, { now: NOW + 180_000 });
  assert.deepEqual(started.changed, [9103]);
  assert.equal(allViews(started).line.running[0].cars_done, 1);
  assert.deepEqual(movedKeys(allViews(third).details, allViews(started).details), ['t:9103'], 'a car that started moves its head-only train');

  const filed = structuredClone(third);
  const board = filed.calls.board.data.trains.find((b) => b.train === 9103);
  for (const c of board.cars) c.known_issue_filed = { 9126: ['#1'], 9127: ['#2', '#3'], 9128: [] }[c.car];
  const ghost = allViews(filed).quality_trends.find((s) => s.key === 'backlog_per_car').points.find((p) => p.running);
  assert.deepEqual([ghost.n, ghost.v], [9103, 1], "the running row counts its done cars' filings alone");
});

test('[2264-68c0a1] changing the shown train between a full and a head-only one never builds a car table from an omitted roster', async () => {
  const reads = [
    () => fullTrains().map(only([9103])),
    () => fullTrains().map(only([])),
    () => fullTrains().map((t) => (t.train === 9103 ? { ...t, state: 'arrived' } : t.train === 9104 ? { ...t, state: 'running' } : t)).map(only([9104])),
  ];
  let at = 0;
  const call = toolsOf(() => reads[at]());
  const raws = [];
  for (at = 0; at < reads.length; at += 1) raws.push(await refreshQuick(call, raws.at(-1) ?? FULL, { now: NOW + at * 60_000 }));
  const views = raws.map(allViews);

  assert.match(render(raws[0]), /#9126 Car 9126/);
  assert.equal(views[0].details[9103].cars.length, 3);
  assert.match(render(raws[1]), /Cars 1\/3 merged · not read in this answer/);
  assert.doesNotMatch(render(raws[1]), /#9126 Car 9126/);
  assert.deepEqual(raws[1].changed, [], 'the same cars read head-only have not moved');
  assert.deepEqual(movedKeys(views[0].details, views[1].details), []);
  assert.match(render(raws[2]), /#9129 Car 9129/);
  assert.equal(views[2].line.running[0].n, 9104);
  assert.equal(views[2].details[9104].cars.length, 2);
  assert.deepEqual(raws[2].changed.sort(), [9103, 9104]);

  for (const [i, v] of views.entries()) {
    for (const [n, d] of Object.entries(v.details)) {
      if (!d.cars_unread) continue;
      assert.deepEqual([d.cars, d.totals, d.backlog, d.merged_price, d.findings_read], [null, null, null, null, false], `read ${i}, #${n}`);
      assert.equal(v.quality_detail[n]?.table?.cars_unread ?? true, true, `read ${i}, #${n}: its quality table`);
    }
  }
  const ix = indexOf(raws[1]);
  assert.equal(carTable(raws[1], ix.trainOf.get(9102), undefined, ix).cars_unread, true);
  const gated = structuredClone(raws[1]);
  gated.calls.status.data.status.trains = fullTrains().map((t) => headOnly({ ...t, gate: { verdict: 'STOP', car: 9126 } }));
  assert.equal(allViews(gated).details[9103].gate.open, true, 'a STOP is never read as past without the roster');
  assert.match(render(gated), /GATE FAIL/);
});

test('[2264-30b8a5] a full status renders the same tree as before this car', () => {
  const views = allViews(FULL);
  const keys = (v) => (v && typeof v === 'object' ? [...Object.keys(v), ...Object.values(v).flatMap(keys)] : []);
  assert.equal(keys(views).includes('cars_unread'), false);
  for (const t of FULL.calls.status.data.status.trains) {
    const s = [...views.line.running, ...views.line.next, ...views.line.arrived].find((x) => x.n === t.train);
    assert.deepEqual([s.cars_done, s.cars_total, s.last_at, 'change' in s], [t.cars.filter((c) => c.state === 'merged').length, t.cars.length, t.heartbeat?.at ?? newestOf(t.cars), false]);
    assert.deepEqual(views.details[t.train].cars.map((c) => c.n), t.cars.toSorted((a, b) => (a.place ?? 0) - (b.place ?? 0)).map((c) => c.car));
  }
  const mixed = structuredClone(FULL);
  mixed.calls.status.data.status.trains = fullTrains().map(only([9103]));
  assert.deepEqual(allViews(mixed).details[9103], views.details[9103], 'a head-only neighbour leaves a full train as it was');

  const status = FULL.calls.status.data.status;
  const flipped = structuredClone(status);
  flipped.trains[0].cars[1].state = 'merged';
  assert.deepEqual([changedTrains(status, structuredClone(status)), changedTrains(status, flipped)], [[], [9103]]);

  const gated = structuredClone(FULL);
  gated.calls.status.data.status.trains[0].gate = { verdict: 'STOP', car: 9126 };
  assert.equal(allViews(gated).details[9103].gate.open, false);
  gated.calls.status.data.status.trains[0].gate.car = 9127;
  assert.equal(allViews(gated).details[9103].gate.open, true);

  const text = render(FULL);
  assert.match(text, /Cars 1\/3 merged/);
  assert.doesNotMatch(text, /not read in this answer/);
});
