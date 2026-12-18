import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { allViews } from '../../train/ops/core/model.mjs';
import { refreshHeavy, refreshQuick } from '../../train/ops/core/refresh.mjs';
import { PANE, paneCommand, paneView, registerPane, reopenPane, TELEMETRY, TICK_MS } from '../../hooks/train-pane.mjs';
import { hubView } from '../../hooks/ui-kit.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/ops/raw.json'), 'utf8'));
const AT = Date.parse(FIXTURE.fetched_at);
const E = Object.fromEntries(['Box', 'Text', 'Markdown', 'Link', 'Button', 'Code'].map((type) => [type, (props) => ({ type, props })]));
const nodes = (n) => (!n || typeof n !== 'object' ? [] : Array.isArray(n) ? n.flatMap(nodes) : [n, ...nodes(n.props?.children)]);
const words = (tree) => nodes(tree).flatMap(({ props }) => [props?.children, props?.text, props?.label].filter((x) => typeof x === 'string')).join('\n');
const settle = async () => {
  for (let i = 0; i < 80; i++) await new Promise((r) => setImmediate(r));
};
const KEY = 'pane:/work/shop';
/** What the Train view draws: the snapshot's status and depot, health, the board, the shown train's figures, the newest arrived train's ride check. */
const DRAWN = new Set(['status', 'depot', 'health', 'board', 'findings', 'train_figures', 'ride_check']);

/** The fixture deployment's status MCP, every train's figures served from #9103's journal rows. @param {any} world */
function answer(world, name, args = {}) {
  const c = world.calls;
  const q = c.train_quality[9103];
  const n = args.train;
  if (name === 'findings') return { findings: [] };
  if (name === 'train_figures') return { board: { trains: c.board.data.trains.filter((t) => t.train === n) }, ride_check: c.ride_check[n]?.data ?? { why: 'no ride check' }, cost_per_car: q.cost_per_car.data, review_yield: q.review_yield.data, railgun: q.railgun.data, car_facts: { cars: [] } };
  if (name === 'ride_check') return c.ride_check[n]?.data ?? null;
  if (name === 'cost_per_car') return q.cost_per_car.data;
  return c[name]?.ok ? c[name].data : null;
}

function session({ kept = {}, panes = [{ id: PANE, isPlaced: true }], world = structuredClone(FIXTURE) } = {}) {
  const hooks = new Map();
  const state = paneView();
  const seen = { calls: /** @type {string[]} */ ([]), opened: [], closed: [], commands: [], store: new Map(Object.entries(kept)) };
  const timers = new Map();
  let now = AT;
  registerPane((event, filter, fn) => hooks.set(`${event}:${JSON.stringify(filter)}`, fn), hubView(), state);
  const $ = {
    plugin: { root: '/plugin' },
    session: { cwd: async () => '/work/shop' },
    store: { get: async (k) => seen.store.get(k), set: async (k, v) => void seen.store.set(k, v), delete: async (k) => void seen.store.delete(k) },
    command: { register: async (c) => void seen.commands.push(c.name) },
    process: { run: async () => ({ exitCode: 1, stdout: '', stderr: '' }) },
    clock: { now: async () => now, every: (ms, fn) => (timers.set(ms, fn), { cancel() {} }), sleep: async () => {} },
    mcp: {
      connect: async () => ({ isConnected: true, server: 'plugin:rational-trains:trains' }),
      call: async (_server, name, args = {}) => {
        seen.calls.push(args.train == null ? name : `${name}#${args.train}`);
        const data = answer(world, name, args);
        return data == null ? { isError: true, content: [{ type: 'text', text: `no ${name} here` }] } : { isError: false, content: [{ type: 'text', text: JSON.stringify(data) }] };
      },
    },
    ui: { panes: async () => panes, open: async (p) => (seen.opened.push(p.id), { isPlaced: true }), close: async (p) => void seen.closed.push(p.id), resolve: () => E, invalidate() {} },
  };
  const hook = (event, filter) => hooks.get(`${event}:${JSON.stringify(filter)}`);
  return {
    $, hooks, state, seen, world,
    run: async (command = PANE) => {
      const said = await hook('command.run', { command })($, { command, args: '' });
      await settle();
      return said;
    },
    tick: async (ms = TICK_MS) => {
      now += ms;
      timers.get(TICK_MS)();
      await settle();
    },
    render: (id = PANE) => hook('ui.render', { component: 'Pane', requestId: id })($, { surface: 'terminal', requestId: id, props: { bodyColumns: 160 } }),
    reads: () => seen.calls.splice(0),
    get now() {
      return now;
    },
  };
}

/** The Train view's figures of the shown train, and health, as the pane holds them. @param {any} s @param {number} n */
function filled(s, n) {
  const v = allViews(s.state.raw);
  return [v.health?.ok, v.details[n]?.findings_read, v.details[n]?.facts_read, v.line.meta.tools.map((t) => t.tool).sort()];
}

// protects: [2422-54cf43] a Telemetry pane an older plugin left open orphaned after a reload, or its refused close retried or pointing to a gone command
test('[2422-54cf43] a legacy Telemetry pane open across a reload closes and opens Train; a refused close says why and /trains-dispatcher, once', async () => {
  const reloaded = session({ kept: { [KEY]: { tab: 'telemetry' } }, panes: [{ id: TELEMETRY, isPlaced: true }] });
  await reopenPane(reloaded.$, reloaded.state, { isInteractive: true });
  assert.deepEqual(reloaded.seen.opened, [PANE], 'the kept record reopens Train');
  const said = words(await reloaded.render(TELEMETRY));
  await settle();
  assert.match(said, /The telemetry is in the Factory Center now/);
  assert.deepEqual([reloaded.seen.closed, reloaded.seen.opened], [[TELEMETRY], [PANE, PANE]]);
  await reloaded.render(TELEMETRY);
  await settle();
  assert.deepEqual(reloaded.seen.closed, [TELEMETRY], 'closed once');

  const pinned = session({ panes: [{ id: TELEMETRY, isPlaced: true }] });
  pinned.$.ui.close = async (p) => {
    pinned.seen.closed.push(p.id);
    throw new Error('the pane is pinned');
  };
  await pinned.render(TELEMETRY);
  await settle();
  const refused = words(await pinned.render(TELEMETRY));
  await settle();
  assert.match(refused, /could not be closed \(the pane is pinned\): close it, and open \/trains-dispatcher/);
  assert.doesNotMatch(refused, /trains-telemetry/);
  assert.deepEqual([pinned.seen.closed, pinned.seen.opened], [[TELEMETRY], []], 'tried once, no pane opened over it');
});

// protects: [2422-ab2478] the pane paying for the Telemetry tab's reads it no longer draws, or losing its health and car figures without them
test('[2422-ab2478] initial, repeated and periodic full refreshes and a change of the shown train make only the pane\'s reads, its health and car figures filled', async (t) => {
  const s = session();
  t.mock.method(Date, 'now', () => s.now);
  await s.run();
  const initial = s.reads().sort();
  assert.deepEqual(initial, ['board', 'depot', 'findings#9103', 'health', 'ride_check#9102', 'status', 'train_figures#9103']);
  assert.deepEqual(filled(s, 9103), [true, true, true, ['board', 'depot', 'health', 'status']]);

  await s.tick();
  assert.deepEqual(s.reads().sort(), ['depot', 'status#9103'], 'a repeated refresh with nothing moved');
  await s.tick();
  assert.deepEqual(s.reads().sort(), ['depot', 'health', 'status#9103'], 'health once a minute');
  await s.tick(10 * 60_000);
  assert.deepEqual(s.reads().sort(), initial.map((c) => (c === 'status' ? 'status#9103' : c)), 'the full refresh every ten minutes');
  assert.deepEqual(filled(s, 9103), [true, true, true, ['board', 'depot', 'health', 'status']]);

  s.world.calls.status.data.status.trains.find((t) => t.train === 9103).state = 'arrived';
  await s.tick();
  assert.deepEqual(s.reads().sort(), ['depot', 'findings#9103', 'findings#9104', 'health', 'status#9103', 'train_figures#9103', 'train_figures#9104'], "the next train shown, its figures, and the arrived one's for its ride check");
  assert.deepEqual(filled(s, 9104), [true, true, true, ['board', 'depot', 'health', 'status']]);
  assert.match(words(await s.render()), /#9104/);
});

// protects: [2422-ab2478] a train that arrived keeping its old ride check in Waits for you, or one that closed shown as an older train, until the full refresh
test('[2422-ab2478] a train that arrives or closes beside the shown one is read again for what the pane draws of it', async (t) => {
  const world = structuredClone(FIXTURE);
  const st = world.calls.status.data.status;
  st.trains = st.trains.filter((x) => x.train === 9102);
  world.calls.board.data.trains = world.calls.board.data.trains.filter((b) => b.train === 9102 || b.train === 9101).map((b) => (b.train === 9101 ? { ...b, state: 'closed' } : b));
  const s = session({ world });
  t.mock.method(Date, 'now', () => s.now);
  await s.run();
  assert.match(words(await s.render()), /#9102 .*\n ARRIVED /);
  s.reads();
  world.calls.board.data.trains.find((b) => b.train === 9102).state = 'closed';
  st.trains = [];
  await s.tick();
  assert.deepEqual(s.reads().sort(), ['depot', 'findings#9102', 'health', 'status#9102', 'train_figures#9102'], 'the dropped train read again, before the full refresh');
  assert.match(words(await s.render()), /#9102 closed · nothing rides/);
});

// protects: [2422-ab2478] a shown draft train's unfinished ride check drawn as a failure under Waits for you
test('[2422-ab2478] a shown train that is not riding keeps no ride check from its figures, the newest arrived one\'s stays', async () => {
  const world = structuredClone(FIXTURE);
  world.calls.status.data.status.trains = world.calls.status.data.status.trains.filter((x) => x.train !== 9103);
  world.calls.ride_check[9104] = { ok: true, data: { train: 9104, verdict: 'not arrived', rungs: [{ mark: '❌', rung: 'cars', text: '#9104 has no sub-issue' }] } };
  const s = session({ world });
  await s.run();
  assert.ok(s.reads().includes('train_figures#9104'), 'the shown draft train is figured');
  assert.deepEqual(Object.keys(s.state.raw.calls.ride_check), ['9102']);
  assert.doesNotMatch(words(await s.render()), /no sub-issue/);
});

// protects: [2422-dc727d] the Factory Center reading less, or other trains' figures, once the pane selects its reads
test('[2422-dc727d] the Factory Center\'s reads are unchanged by the selection', async () => {
  const asked = [];
  const call = async (name, args = {}) => {
    asked.push(args.train == null ? (args.trains ? `${name}#${args.trains.join(',')}` : name) : `${name}#${args.train}`);
    const data = answer(FIXTURE, name, args);
    return data == null ? { ok: false, error: 'none', ms: 1 } : { ok: true, data, ms: 1 };
  };
  const raw = await refreshQuick(call, null, { now: AT });
  assert.deepEqual(raw.heavy_due, { all: true, trains: [9103], why: 'none yet' }, 'a refresh with no selection records none');
  const patch = await refreshHeavy(call, raw, { now: AT });
  assert.deepEqual(asked.sort(), [
    'board', 'compute_costs', 'cost_per_car#9101', 'cost_per_car#9102', 'cost_per_car#9104', 'coverage', 'depot', 'findings#9103', 'flaky_files', 'health', 'manual_tail', 'notifications',
    'railgun', 'railgun#9101', 'review_yield', 'review_yield#9101', 'ride_check#9102', 'scorecard', 'slowest_files', 'static_analysers', 'status', 'telemetry',
    'tests_trend', 'train_figures#9103', 'waiting',
  ], "the reads the train branch's refresh.mjs made before this car, on the same fixture");
  assert.deepEqual(Object.keys(patch.calls).sort(), ['board', 'compute_costs', 'costs_by_train', 'coverage', 'flaky_files', 'health', 'notifications', 'rail_by_train', 'railgun', 'review_yield', 'ride_check', 'scorecard', 'slowest_files', 'static_analysers', 'tests_trend', 'train_quality', 'yield_by_train']);
});

// protects: [2422-2bf8ae] the Train / Telemetry buttons still drawn over the pane
test('[2422-2bf8ae] the pane renders the Train view with no tab row and no Telemetry button', async () => {
  const s = session();
  await s.run();
  const tree = await s.render();
  assert.match(words(tree), /🚅 #9103 Quiet Harbor Express/);
  assert.deepEqual(nodes(tree).filter((n) => /^tab/.test(String(n.props?.key ?? ''))), []);
  assert.deepEqual(nodes(tree).filter((n) => n.type === 'Button' && /Train|Telemetry/.test(String(n.props.label))), []);
  assert.doesNotMatch(words(tree), /Telemetry/);
});

// protects: [2422-84028a] a pane an older plugin remembered at its Telemetry tab never reopening, or reopening on an error
test('[2422-84028a] a stored tab: telemetry from an older plugin opens the Train view', async () => {
  const panes = [];
  const s = session({ kept: { [KEY]: { tab: 'telemetry' } }, panes });
  await reopenPane(s.$, s.state, { isInteractive: true });
  await settle();
  assert.deepEqual(s.seen.opened, [PANE]);
  panes.push({ id: PANE, isPlaced: true });
  const tree = await s.render();
  await settle();
  assert.match(words(await s.render()), /🚅 #9103 Quiet Harbor Express/);
  assert.doesNotMatch(words(tree), /error/i);
  assert.deepEqual(s.seen.store.get(KEY), { tab: 'train' }, 'kept again as the one view');
  for (const tab of [undefined, 'trends']) {
    const odd = session({ kept: tab ? { [KEY]: { tab } } : {}, panes: [] });
    await reopenPane(odd.$, odd.state, { isInteractive: true });
    assert.deepEqual(odd.seen.opened, [], String(tab));
  }
});

// protects: [2422-bd1b32] /trains-telemetry still offered, or a Telemetry-only read still made
test('[2422-bd1b32] /trains-telemetry is no longer registered, and no read the Train view does not draw is made', async (t) => {
  const s = session();
  t.mock.method(Date, 'now', () => s.now);
  await paneCommand(s.$);
  assert.deepEqual(s.seen.commands, [PANE]);
  assert.equal(s.hooks.has(`command.run:${JSON.stringify({ command: TELEMETRY })}`), false);
  await s.run();
  for (const ms of [TICK_MS, TICK_MS, 10 * 60_000]) await s.tick(ms);
  const made = s.reads();
  assert.deepEqual([...new Set(made.map((c) => c.split('#')[0]))].filter((n) => !DRAWN.has(n)), []);
  assert.deepEqual([...new Set(made.filter((c) => c.includes('#')))].sort(), ['findings#9103', 'ride_check#9102', 'status#9103', 'train_figures#9103'], "no other train's figures");
});
