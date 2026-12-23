// The Factory Center's model, status-3 (#1834): what a reader sees on the fixture snapshot.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { allViews, trainDetail } from '../../train/ops/core/model.mjs';
import { qualityView } from '../../train/ops/core/quality.mjs';
import { telemetryView } from '../../train/ops/core/telemetry.mjs';
import { todoRead, todoTasks } from '../../train/ops/core/todo.mjs';
import { triageItems } from '../../train/ops/core/triage.mjs';

const raw = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/ops/raw.json'), 'utf8'));
const ARRIVED = 9102;
const RUNNING = 9103;
const boardOf = (/** @type {any} */ r) => r.calls.board.data.trains.find((/** @type {any} */ t) => t.train === ARRIVED);

/** @param {[number, string, string | null, string][]} trains @param {Record<string, unknown>} row */
function queued(trains, row) {
  const s = structuredClone(raw);
  const status = s.calls.status.data.status;
  const of = new Map(status.trains.map((/** @type {any} */ t) => [t.train, t]));
  status.trains = trains.map(([n, state, version, go]) => ({ ...structuredClone(of.get(n) ?? of.get(9104)), train: n, state, version, go }));
  status.dispatch = [{ train: null, version: null, previous: null, holds: [], unread: [], ...row }];
  return s;
}
const says = (/** @type {any} */ world) => allViews(world).line.signal.dispatch.map((/** @type {any} */ d) => d.says);

// protects: [1834-a8bef6] an open indented item under a done parent drawn as a child of the card before it
test('[1834-a8bef6] an open item under a done parent is a card of its own, never a child of the previous open card', () => {
  const body = '## Candidates for cars\n- [ ] **One**\n- [x] **Two**\n  - [ ] **Under two**\n- [ ] **Three**\n  - [ ] **Under three**\n';
  const listed = todoRead({ ok: true, ms: 1, data: { place: 'git origin rt/todo TODO.md', kind: 'git', state: 'listed', why: null, url: null, updated_at: '2026-11-30T10:00:00Z', body, archived: [] } });
  const cards = todoTasks({ ...raw, todo: listed }).sections.flatMap((/** @type {any} */ s) => s.items);
  assert.deepEqual(cards.map((/** @type {any} */ c) => [c.title, c.children.map((/** @type {any} */ k) => k.title)]), [['One', []], ['Under two', []], ['Three', ['Under three']]]);
  const triage = triageItems({ ...raw, todo: listed }).filter((/** @type {any} */ i) => i.kind === 'todo');
  assert.deepEqual(triage.map((/** @type {any} */ i) => i.id), cards.map((/** @type {any} */ c) => c.id), 'each card is one My triage can take');
});

// protects: [1912-a7c6e5] the second open sub-item under a done parent folded into its sibling and left out of My triage
test('[1912-a7c6e5] two open sub-items under a done parent are two roots, and both reach My triage', () => {
  const body = '## Candidates for cars\n- [x] **Done parent**\n  - [ ] **First under it**\n    - [ ] **Its own child**\n  - [ ] **Second under it**\n- [ ] **After**\n';
  const listed = todoRead({ ok: true, ms: 1, data: { place: 'git origin rt/todo TODO.md', kind: 'git', state: 'listed', why: null, url: null, updated_at: '2026-11-30T10:00:00Z', body, archived: [] } });
  const cards = todoTasks({ ...raw, todo: listed }).sections.flatMap((/** @type {any} */ s) => s.items);
  assert.deepEqual(cards.map((/** @type {any} */ c) => [c.title, c.children.map((/** @type {any} */ k) => k.title)]), [['First under it', ['Its own child']], ['Second under it', []], ['After', []]]);
  const triage = triageItems({ ...raw, todo: listed }).filter((/** @type {any} */ i) => i.kind === 'todo');
  assert.deepEqual(triage.map((/** @type {any} */ i) => i.title), ['First under it', 'Second under it', 'After']);
});

// protects: [1834-d83cf4] a car with an API price and no paid cost left out of the train's API total
test('[1834-d83cf4] a car priced at API prices alone counts among the priced, in the API total; its reviews and tests stay unknown', () => {
  const r = structuredClone(raw);
  const shown = () => (({ reviews_tests, api, priced, of }) => [reviews_tests, api, priced, of])(trainDetail(r, ARRIVED).cost);
  boardOf(r).cars = [{ car: 1, values: { 'Cost (USD)': 2, 'API price (USD)': 5 } }, { car: 2, values: { 'Cost (USD)': null, 'API price (USD)': 3 } }, { car: 3, values: { 'Cost (USD)': 1, 'API price (USD)': null } }, { car: 4, values: {} }];
  assert.deepEqual(shown(), [{ usd: 3, known: 2, unknown: 2 }, { usd: 8, known: 2, unknown: 2 }, 2, 4]);
  boardOf(r).cars = [{ car: 2, values: { 'API price (USD)': 3 } }];
  assert.deepEqual(shown(), [{ usd: null, known: 0, unknown: 1 }, { usd: 3, known: 1, unknown: 0 }, 1, 1]);
});

// protects: [1834-b2d202] "+N unknown" in the trains table for cars that were never worked
test('[1834-b2d202] the trains table counts an unknown cost only over the cars that were worked', () => {
  const r = structuredClone(raw);
  const never = { 'Cost (USD)': 'a car with no PR: nothing was worked' };
  boardOf(r).cars = [{ car: 1, values: { 'Cost (USD)': 2 } }, { car: 2, values: {} }, { car: 3, values: {}, why: never }, { car: 4, values: {}, why: never }];
  const row = qualityView(r).trains.find((/** @type {any} */ t) => t.n === ARRIVED);
  assert.deepEqual([row.cost, row.cost_unknown, row.cost_unpriced, row.cars_worked], [2, 1, 1, 2]);
});

// protects: [1834-3579b5] an enforced tool whose rules are all report-only labelled "at the ratchet"
test("[1834-3579b5] a tool is held only when one of its rules is held; enforce mode with report-only rules reads report", () => {
  const act = (/** @type {any[]} */ findings) => telemetryView({ calls: { static_analysers: { ok: true, data: { branch: 'main', run_id: 'r1', findings }, ms: 1 } } }).act.tools[0].state;
  const tool = { tool: 'jscpd', kind: 'tool', status: 'ok', mode: 'enforce', count: null };
  const rule = (/** @type {boolean} */ held) => ({ tool: 'jscpd', kind: 'rule', rule: 'lines', status: 'ok', count: 40, baseline: 40, held });
  assert.equal(act([tool, rule(false)]), 'report');
  assert.equal(act([tool, rule(true)]), 'held');
});

// protects: [1834-a09c6b] a ready train with a go box open read as "next" or "waits for #N", though the dispatcher will not start it
test('[1834-a09c6b] a ready train whose go is incomplete waits for its go boxes', () => {
  assert.deepEqual(says(queued([[9104, 'ready', '0.9.4', 'x-']], { train: 9104, version: '0.9.4' })), ['waits for its go boxes']);
  assert.deepEqual(says(queued([[9103, 'running', '0.9.3', 'xxx'], [9104, 'ready', '0.9.4', 'x-']], { train: 9104, version: '0.9.4', previous: 9103 })), ['waits for its go boxes, then for #9103']);
  assert.deepEqual(says(queued([[9104, 'ready', '0.9.4', 'xx']], { train: 9104, version: '0.9.4' })), ['next']);
});

// protects: [1834-528e43] "next" stated as fact for a train whose previous train the dispatcher could not know
test('[1834-528e43] a forming train with no version is never next: its previous train is not known', () => {
  const unread = ['#9104 has no version, so its previous train is not known'];
  assert.deepEqual(says(queued([[9104, 'ready', null, 'xx']], { train: 9104, unread })), ['its previous train is not known']);
  assert.deepEqual(says(queued([[9104, 'ready', '0.9.4', 'xx']], { train: 9104, version: '0.9.4' })), ['next'], 'a version and no previous train is next');
});

// protects: [1834-17d195] build ● on a car whose newest PR was closed while its lane rebuilds
test('[1834-17d195] a working car builds even with a PR number; an open PR is built', () => {
  const build = (/** @type {Record<string, unknown>} */ edit) => {
    const copy = structuredClone(raw);
    const car = copy.calls.status.data.status.trains.find((/** @type {any} */ t) => t.train === RUNNING).cars.find((/** @type {any} */ c) => c.car === 9128);
    Object.assign(car, edit);
    return trainDetail(copy, RUNNING).cars.find((/** @type {any} */ c) => c.n === 9128).road.steps.find((/** @type {any} */ s) => s.name === 'build').mark;
  };
  assert.equal(build({ state: 'working', lane: '2', pr: 9138 }), 'doing');
  assert.equal(build({ state: 'review', lane: '2', pr: 9138 }), 'done');
  assert.equal(build({ state: 'planned', lane: null, pr: null }), 'todo');
});
