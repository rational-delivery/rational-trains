import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { stateDir } from '../../lib/files.mjs';
import { statusTools } from '../../train/status/mcp-server.mjs';
import { allViews } from '../../train/ops/core/model.mjs';
import { carsChange } from '../../train/ops/core/base.mjs';
import { answerOf, PANE, TICK_MS, paneView, registerPane } from '../../hooks/train-pane.mjs';
import { hubView } from '../../hooks/ui-kit.mjs';

const AT = '2026-12-03T12:00:00.000Z';
const NOW = Date.parse(AT);
const LIMIT = 60_000;
const E = Object.fromEntries(['Box', 'Text', 'Markdown', 'Link', 'Button', 'Code'].map((type) => [type, (props) => ({ type, props })]));
const bytes = (data) => Buffer.byteLength(JSON.stringify(data));
const ok = (data) => ({ ok: true, data, ms: 1 });
const nodes = (n) => !n || typeof n !== 'object' ? [] : Array.isArray(n) ? n.flatMap(nodes) : [n, ...nodes(n.props?.children)];
const words = (tree) => nodes(tree).flatMap(({ props }) => [props?.children, props?.text, props?.label].filter((x) => typeof x === 'string')).join('\n');
const turn = () => new Promise((resolve) => setImmediate(resolve));
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
};

function cli(data, limit = LIMIT) {
  const text = JSON.stringify(data);
  return { isError: false, content: [{ type: 'text', text: text.length > limit
    ? `Error: result (${text.length} characters) exceeds maximum allowed tokens. Output has been saved to /tmp/2010-mcp-result.txt`
    : text }] };
}

const PLAN = Object.freeze([[9300, 36, 'running'], [9301, 2, 'running'], [9299, 2, 'arrived']]);
const QUOTA = 'waiting (quota): exceeded quota: rt-quota, requested: cpu=4, used: cpu=8, limited: cpu=8';

/** #2230's stages as a real run writes them: an older run that waited and ended, the newest waiting now or expired. */
function waits(n, i, event) {
  const run = (at) => `2026-12-03T${at.replace(':', '-')}-00Z_feat-${n}-a-car-of-a-real-product_4887125d_78f6b6`;
  const newest = run('11:50');
  return [
    event(`${run('08:00')}:tests_start`, 'tests_start', '08:00'), event(`${run('08:00')}:tests_waiting`, 'tests_waiting', '08:01', { detail: QUOTA }),
    event(`${run('08:00')}:tests_resumed`, 'tests_resumed', '08:20'), event(`${run('08:00')}:tests_end`, 'tests_end', '08:40'),
    event(`${newest}:tests_start`, 'tests_start', '11:50'), event(`${newest}:tests_waiting`, 'tests_waiting', '11:51', { detail: QUOTA }),
    ...(i % 3 === 0 ? [event(`${newest}:tests_wait_expired`, 'tests_wait_expired', '11:59', { detail: `${QUOTA}; not run (waited too long)` })] : []),
  ];
}

function product(plan = PLAN, { waited = false } = {}) {
  const car = (train, i) => {
    const n = train * 100 + i;
    const pr = n + 100_000;
    const event = (id, stage, at, extra = {}) => ({ id, stage, at: `2026-12-03T${at}:00.000Z`, pr, ...extra });
    return {
      car: n, pr, place: i + 1, title: `Fixture car ${n}`, state: i % 4 === 0 ? 'merged' : 'ready', depends: [],
      lane: null, hand_back: { at: '2026-12-03T11:00:00.000Z', status: 'ready' },
      workflow: { stage: 'status_ready', at: '2026-12-03T11:10:00.000Z' },
      moments: [{ stage: 'review_landed', at: '2026-12-03T11:58:00.000Z' }],
      review: { rounds: 2, verdicts: [
        { reviewer: 'sonnet', round: 1, gate: 'FAIL', kept: 2, real: 1, false: 1, failed: null },
        { reviewer: 'sonnet', round: 2, gate: 'PASS', kept: 0, real: 0, false: 0, failed: null },
        { reviewer: 'codex', round: 1, gate: null, kept: null, real: null, false: null, failed: 'quota' },
      ] },
      tests: { verdict: 'PASSED', total: 40, passed: 39, skipped: 1 }, size: { said: 'about 210 code lines' }, effort_set: 'xhigh',
      events: [
        ...Array.from({ length: 8 }, (_, j) => event(`old-${n}-${j}`, 'review_landed', '09:00', { reviewer: 'sonnet', detail: `Review evidence ${j}: ${'x'.repeat(800)}` })),
        event(`${n}:tests_start`, 'tests_start', '10:00'), event(`${n}:tests_end`, 'tests_end', '10:10'),
        ...(i % 4 === 1 ? [event(`${n}-new:tests_start`, 'tests_start', '11:40')] : []),
        event(`${n}:review_start`, 'review_start', '10:20', { reviewer: 'sonnet' }),
        event(`${n}:review_landed`, 'review_landed', '10:30', { reviewer: 'sonnet' }),
        ...(i % 4 === 2 ? [event(`${n}-new:review_start`, 'review_start', '11:45', { reviewer: 'codex' })] : []),
        event(`${n}:handed_back`, 'handed_back', '11:00'),
        ...(i % 4 === 3 ? [event(`${n}:queue_stopped`, 'queue_stopped', '11:50', { detail: 'review verification pending' })] : []),
        ...(i === 0 ? [event(`${n}:known`, 'known_issue_filed', '11:30', {
          reviewer: 'sonnet', head: 'head-2010', detail: `train #${train} · S1 · P2 · #99901`, link: `https://github.com/${REPO}/issues/99901`,
        })] : []),
        ...(waited ? waits(n, i, event) : []),
      ],
    };
  };
  const trains = plan.map(([n, count, state]) => ({
    train: n, state, kind: 'standard', version: `0.8.${n - 9290}`, short_name: `Product ${n}`, go: 'xxx',
    heartbeat: n === 9300 ? { at: '2026-12-03T11:55:00.000Z', line: 'reviews in progress' } : null,
    roles: { conductor: { model: 'model-a' }, developers: { model: 'model-b', effort: 'high' }, executor: 'codex', helpers: 'model-h' },
    cars: Array.from({ length: count }, (_, i) => car(n, i)), critical_path: [],
    progress: { done: 3, of: 10, pct: 30, current: 'cars', stages: [{ name: 'cars', dots: '●◐○' }] },
  }));
  const status = { trains, waiting: [], costs: { trains: [], cars: [] }, sources: {}, dispatch: [] };
  const historical = { train: 9280, state: 'closed', kind: 'standard', version: '0.8.1', short_name: 'Closed journal train', cars: Array.from({ length: 12 }, (_, i) => car(9280, i)) };
  const all = [...trains, historical];
  const measured = all.map((t) => t.cars[0]);
  const rows = {
    trains_latest: all.map((t) => ({ train_issue: t.train, state: t.state, kind: t.kind, version: t.version, short_name: t.short_name })),
    cars_latest: all.flatMap((t) => t.cars.map((c) => ({ train_issue: t.train, car_issue: c.car, pr: c.pr, state: c.state === 'merged' || t.state === 'closed' ? 'MERGED' : 'OPEN', branch: `feat/${c.car}`, version: t.version, opened_at: '2026-12-03T08:00:00.000Z', merged_at: c.state === 'merged' ? '2026-12-03T11:00:00.000Z' : null }))),
    car_events_latest: all.flatMap((t) => t.cars.flatMap((c) => c.events.filter((e) => e.stage === 'known_issue_filed').map((e) => ({ ...e, event_id: e.id, ts: e.at })))),
    review_runs_latest: measured.map((c) => ({ pr: c.pr, reviewer: 'sonnet', round: 1, verified_real: 2, verified_false: 1, cost_usd: 0.5, billing: 'platform key' })),
    test_runs_cars: measured.map((c) => ({ car_pr: c.pr, run_id: `tests-${c.car}`, commit: 'head-2010', started_at: '2026-12-03T10:00:00.000Z', verdict: 'PASSED', tests_total: 40, tests_passed: 39, tests_skipped: 1, wall_seconds: 30, cost_usd: 0.25 })),
    car_costs_latest: measured.map((c) => ({ pr: c.pr, api_price_usd: 8.25, human_hours: 3 })),
    findings_latest: trains.map((t) => ({ train_issue: t.train, car_issue: t.cars[0].car, pr: t.cars[0].pr, head: 'head-2010', finding_id: 'S1', finding_key: `F${t.train}`, reviewer: 'sonnet', round: 1, severity: 'P2', verdict: 'real', train_run_at: null })),
  };
  const query = (sql) => {
    const text = typeof sql === 'string' ? sql : sql.bigquery;
    const view = /FROM\s+`[^`]*\.([a-z_]+)`/i.exec(text)?.[1];
    let got = rows[view] ?? [];
    for (const key of ['train_issue', 'car_issue', 'pr', 'car_pr']) {
      const equal = new RegExp(`\\b${key} = (\\d+)`).exec(text);
      const list = new RegExp(`\\b${key} IN \\(([\\d, ]+)\\)`).exec(text);
      if (equal) got = got.filter((r) => Number(r[key]) === Number(equal[1]));
      if (list) got = got.filter((r) => list[1].split(',').map(Number).includes(Number(r[key])));
    }
    return structuredClone(got);
  };
  return { status, query };
}

async function server(t, world = product()) {
  t.mock.method(Date, 'now', () => NOW);
  const file = path.join(stateDir(), 'snapshot.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const write = () => fs.writeFileSync(file, JSON.stringify({ schema: 2, at: AT, repo: REPO, status: world.status }));
  write();
  t.after(() => fs.rmSync(file, { force: true }));
  const tools = await statusTools({ now: () => new Date(NOW), journal: {
    readStore: () => 'bigquery', writeStore: () => 'bigquery', readToken: () => 'fixture',
    freshness: () => ({ store: 'bigquery', synced_at: AT, stale: false, why: null }),
    journalName: (name) => name,
    readOnlyQuery: async (sql) => world.query(sql),
  } });
  return { tools, world, write };
}

function session(read, { limit = LIMIT, full = false } = {}) {
  const hooks = new Map();
  const state = paneView();
  const calls = [];
  const timers = new Map();
  let now = NOW;
  let invalidated = 0;
  registerPane((event, filter, fn) => hooks.set(`${event}:${JSON.stringify(filter)}`, fn), hubView(), state);
  const $ = {
    plugin: { root: '/fixture-plugin' }, session: { cwd: async () => '/fixture-product' }, store: { set: async () => {} },
    process: { run: async () => ({ exitCode: 1, stdout: '', stderr: '' }) },
    clock: { now: async () => now, every: (ms, fn) => (timers.set(ms, fn), { cancel() {} }) },
    mcp: {
      connect: async () => ({ isConnected: true, server: 'fixture-status' }),
      call: async (_server, name, args = {}) => {
        const passed = full ? (args.train == null ? {} : { train: args.train }) : args;
        try {
          const data = await read(name, passed);
          const result = cli(data, limit);
          calls.push({ name, args: structuredClone(passed), data, result });
          return result;
        } catch (e) {
          return { isError: true, content: [{ type: 'text', text: e.message }] };
        }
      },
    },
    ui: { panes: async () => [{ id: PANE, isPlaced: true }], open: async () => ({ isPlaced: true }), resolve: () => E, invalidate: () => { invalidated += 1; } },
  };
  const hook = (event, filter) => hooks.get(`${event}:${JSON.stringify(filter)}`);
  const settle = async () => { for (let i = 0; i < 80; i++) await turn(); };
  return {
    state, calls, settle, get invalidated() { return invalidated; },
    open: async () => { await hook('command.run', { command: PANE })($, {}); await settle(); },
    tick: async () => { now += TICK_MS; timers.get(TICK_MS)(); await settle(); },
    render: async () => hook('ui.render', { component: 'Pane', requestId: PANE })($, { surface: 'terminal', props: { bodyColumns: 200 } }),
  };
}

function readWith(tools) {
  return (name, args) => {
    if (name === 'health') return { findings: [], checked: [{ signal: 'dispatcher', ok: true }] };
    if (name === 'notifications') return { notifications: [] };
    return tools.call(name, args);
  };
}

function display(raw) {
  const views = allViews(raw);
  delete views.line.meta;
  return views;
}

/** #2255: a train the light status carried head-only has no car table to draw, so both sides leave it out. */
function drawn(lightRaw, fullRaw) {
  const [light, full] = [display(lightRaw), display(fullRaw)];
  const unread = Object.keys(light.details).filter((n) => light.details[n].cars_unread);
  for (const v of [light, full]) {
    for (const n of unread) [v.details, v.quality_detail].forEach((m) => delete m[n]);
    for (const k of ['running', 'next', 'arrived']) v.line[k] = v.line[k].map(({ cars_unread: _u, change: _c, ...t }) => t);
  }
  return { light, full, unread: unread.map(Number) };
}

test('[2010-fb51c7] pane status is under 60 KB and preserves every train\'s reviews, filing links, roads and heartbeat fallback', async (t) => {
  const { tools, world } = await server(t);
  const full = await tools.call('status', {});
  assert.equal(full.status.trains.length, 3);
  assert.equal(full.status.trains.reduce((n, train) => n + train.cars.length, 0), 40);
  assert.ok(bytes(full) > 300_000 && bytes(full) < 450_000, `real-product-sized fixture: ${bytes(full)} bytes`);
  const original = JSON.stringify(world.status);
  const s = session(readWith(tools), { limit: Infinity });
  await s.open();
  const got = s.calls.find((c) => c.name === 'status').data;
  const raw = structuredClone(s.state.raw);
  raw.calls.status = ok(full);
  const expected = display(raw);
  assert.equal(expected.details[9300].cars[0].rounds, 2);
  assert.equal(expected.details[9300].cars[0].findings.backlog[0].link, `https://github.com/${REPO}/issues/99901`);
  assert.equal(expected.details[9301].liveness.at, '2026-12-03T11:58:00.000Z');
  const { light, full: whole, unread } = drawn(s.state.raw, raw);
  assert.deepEqual(light, whole, 'light status must retain the information the pane draws, on every train it carries');
  assert.deepEqual(unread, [9299], 'the first read carries the running trains alone');
  assert.deepEqual((await tools.call('status', {})).status, world.status, 'other callers still receive every event');
  assert.equal(JSON.stringify(world.status), original, 'projection must not mutate the source');
  assert.ok(bytes(got) < 60_000, `pane status must be under 60 KB, got ${bytes(got)} bytes`);
});

test('[2010-fb51c7] standalone and bundled pane boards retain figures, unknown reasons and closed journal trains within the size budgets', async (t) => {
  const { tools } = await server(t);
  const full = await tools.call('board', {});
  const selected = await tools.call('train_figures', { train: 9300 });
  const s = session(readWith(tools), { limit: Infinity });
  await s.open();
  const board = s.calls.find((c) => c.name === 'board').data;
  const figures = s.calls.find((c) => c.name === 'train_figures' && c.args.train === 9300).data;
  t.diagnostic(`full board ${bytes(full)} B; full selected figures ${bytes(selected)} B; pane board ${bytes(board)} B; pane selected figures ${bytes(figures)} B`);
  assert.ok(bytes(full) > 60_000, 'the full board exceeds the pane budget before compaction');
  assert.ok(bytes(selected) > LIMIT, 'the selected train reproduces the bundled-board CLI cut too');
  const selectedCars = full.trains.find((train) => train.train === 9300).cars;
  assert.equal(selectedCars[0].values['API price (USD)'], 8.25);
  assert.equal(selectedCars[0].values['Findings real'], 2);
  assert.ok(selectedCars[1].why['API price (USD)'], 'the fixture also exercises unknown-value explanations');
  const baseline = session(readWith(tools), { limit: Infinity, full: true });
  await baseline.open();
  const { light, full: whole } = drawn(s.state.raw, baseline.state.raw);
  assert.deepEqual(light, whole, 'the pane keeps every displayed figure, unknown explanation and historical train');
  assert.ok(allViews(s.state.raw).line.closed.some((train) => train.n === 9280));
  const backlog = allViews(s.state.raw).quality_trends.find((x) => x.key === 'backlog_per_car');
  assert.ok(backlog.points.find((p) => p.n === 9280)?.v > 0, 'a closed journal train keeps its filed known issue count');
  assert.deepEqual(await tools.call('board', {}), full, 'full board contract remains unchanged after a pane call');
  assert.deepEqual(await tools.call('train_figures', { train: 9300 }), selected, 'full bundled answer remains unchanged');
  assert.ok(bytes(board) < 60_000, `standalone pane board must be under 60 KB, got ${bytes(board)}`);
  assert.ok(bytes(figures) < LIMIT, `pane train_figures, including its board, must fit the CLI call, got ${bytes(figures)}`);
});

test('[2010-9a7cd6] a complete pane refresh survives the text-only CLI size limit and retains what the pane draws', async (t) => {
  const { tools } = await server(t);
  const full = session(readWith(tools), { full: true, limit: Infinity });
  await full.open();
  const s = session(readWith(tools));
  await s.open();
  assert.equal(s.state.raw.calls.status.ok, true, 'the pane must request a status that survives the plugin call');
  assert.equal(s.state.heavy, false, 'the complete heavy read finished');
  assert.equal(s.state.raw.calls.board.ok, true, 'standalone board must survive too');
  for (const name of ['status', 'board', 'train_figures']) {
    const seen = s.calls.filter((c) => c.name === name);
    assert.ok(seen.length, `${name} was actually read`);
    assert.ok(seen.every((c) => !('structuredContent' in c.result)), 'the CLI never forwards structuredContent');
    assert.ok(seen.every((c) => answerOf(c.result).ok), `${name} must not be replaced by the CLI`);
  }
  const { light, full: whole } = drawn(s.state.raw, full.state.raw);
  assert.deepEqual(light, whole);
  assert.equal(words(await s.render()), words(await full.render()));
});

test('[2010-bd4bd8] the CLI replacement names its size instead of a JSON parse error', () => {
  const result = cli({ evidence: 'x'.repeat(366_954) });
  const got = answerOf(result);
  assert.equal(got.ok, false);
  assert.match(got.error, /too large for the plugin's call: 366969 characters/i);
  assert.doesNotMatch(got.error, /not JSON/i);
});

test('[2010-bd4bd8] failed and cut first status readings show a warning UNREAD, and a successfully read empty status alone shows IDLE', async (t) => {
  const { tools, world, write } = await server(t);
  const read = readWith(tools);
  for (const failure of ['snapshot unavailable', 'cut']) {
    const s = session(async (name, args) => {
      if (name !== 'status') return read(name, args);
      if (failure === 'cut') return { evidence: 'x'.repeat(366_954) };
      throw new Error(failure);
    });
    await s.open();
    const tree = await s.render();
    const text = words(tree);
    assert.match(text, /\bUNREAD\b/, failure);
    assert.doesNotMatch(text, /\bIDLE\b|No train is formed/, failure);
    assert.match(text, failure === 'cut' ? /too large for the plugin's call: \d+ characters/i : /snapshot unavailable/);
    assert.ok(nodes(tree).some((n) => /UNREAD/.test(String(n.props?.children)) && (n.props?.backgroundColor === 'warning' || n.props?.color === 'warning')), 'UNREAD uses a warning badge');
  }
  world.status.trains = [];
  write();
  const empty = session((name, args) => name === 'board' ? { trains: [] } : read(name, args));
  await empty.open();
  assert.match(words(await empty.render()), /\bIDLE\b/);
  assert.doesNotMatch(words(await empty.render()), /\bUNREAD\b/);
});

test('[2010-bd4bd8] a failed reread marks UNREAD while retaining the last good train, cars and telemetry', async (t) => {
  const { tools } = await server(t);
  const read = readWith(tools);
  let fail = false;
  const s = session((name, args) => {
    if (name === 'status' && fail) throw new Error('status temporarily unavailable');
    return read(name, args);
  }, { limit: Infinity });
  await s.open();
  const before = display(s.state.raw);
  assert.ok(before.details[9300].cars.length);
  fail = true;
  await s.tick();
  const tree = await s.render();
  assert.match(words(tree), /\bUNREAD\b/);
  assert.match(words(tree), /status temporarily unavailable/);
  assert.doesNotMatch(words(tree), /\bIDLE\b|No train is formed/);
  assert.match(words(tree), /#9300 Product 9300/);
  const after = display(s.state.raw);
  assert.deepEqual(after.details[9300].cars, before.details[9300].cars);
  assert.deepEqual(after.quality_detail[9280], before.quality_detail[9280]);
});

test('[2010-0019d4] health and the board become visible while the shown train\'s figures still hold the pane\'s heavy phase open', async (t) => {
  const { tools } = await server(t);
  const read = readWith(tools);
  const figures = deferred();
  const board = deferred();
  let figuresStarted = false;
  const s = session(async (name, args) => {
    if (name === 'board') await board.promise;
    if (name === 'train_figures') { figuresStarted = true; await figures.promise; }
    return read(name, args);
  }, { limit: Infinity });
  t.after(async () => { board.resolve(); figures.resolve(); await s.settle(); });
  await s.open();
  assert.equal(s.state.heavy, true, 'the deliberately held phase is still running');
  assert.ok(s.calls.some((c) => c.name === 'health'));
  const redraws = s.invalidated;
  assert.equal(s.state.raw.calls.health.ok, true, 'onPart must merge health before the figures end');
  assert.equal(s.state.raw.calls.board.pending, true, 'the board has not arrived yet');
  assert.match(words(await s.render()), /all quiet · checked dispatcher/);
  assert.doesNotMatch(words(await s.render()), /Health: loading/);
  board.resolve();
  await s.settle();
  assert.ok(figuresStarted, 'the deliberately held figures were requested');
  assert.equal(s.state.heavy, true);
  assert.equal(s.state.raw.calls.board.ok, true, 'onPart must merge the board before the figures end');
  assert.ok(s.invalidated > redraws, 'another arriving part invalidates the pane again');
  figures.resolve();
  await s.settle();
  assert.equal(s.state.heavy, false);
});

const carried = (data) => data.status.trains.filter((x) => Array.isArray(x.cars)).map((x) => x.train);
const statusCalls = (s) => s.calls.filter((c) => c.name === 'status');
const rawOf = (answer, status) => ({ fetched_at: AT, calls: { status: ok({ ...answer, status }) } });

// protects: [2255-0820fd] the pane's status call names the train it shows, and only that train's cars come back
test('[2255-0820fd] the pane names its train in the status call, and the light answer carries that train\'s cars alone', async (t) => {
  const { tools, world } = await server(t);
  const s = session(readWith(tools));
  await s.open();
  await s.tick();
  const asked = statusCalls(s);
  assert.deepEqual(asked.map((c) => c.args), [{ light: true }, { light: true, train: 9300 }]);
  assert.deepEqual(carried(asked[0].data), [9300, 9301], 'a read that names no train carries the running trains');
  assert.deepEqual(carried(asked[1].data), [9300]);
  for (const head of asked[1].data.status.trains.filter((x) => x.train !== 9300)) {
    const cars = world.status.trains.find((x) => x.train === head.train).cars;
    assert.deepEqual([head.head_only.total, head.head_only.change, 'cars' in head], [cars.length, carsChange(cars), false], `#${head.train}`);
  }
  assert.deepEqual(carried(await tools.call('status', { light: true, train: 9301 })), [9301]);
  assert.match(words(await s.render()), /#930001 Fixture car 930001/);
});

// protects: [2255-6a883d] the snapshot of 2026-12-09 cut by the plugin's call, the pane reading UNREAD on both tabs
test('[2255-6a883d] a snapshot shaped like 2026-12-09 (an arrived train of 35 cars, a running one of 13, three drafts) fits, and the pane draws with no UNREAD', async (t) => {
  const { tools } = await server(t, product([[9298, 35, 'arrived'], [9302, 13, 'running'], [9303, 19, 'draft'], [9304, 10, 'draft'], [9305, 20, 'draft']]));
  assert.ok(bytes(await tools.call('status', {})) > 10 * LIMIT, 'the whole status is far over the call');
  const s = session(readWith(tools));
  await s.open();
  await s.tick();
  for (const c of statusCalls(s)) assert.ok(bytes(c.data) < LIMIT, `light status ${JSON.stringify(c.args)}: ${bytes(c.data)} B`);
  assert.equal(s.state.raw.calls.status.ok, true);
  assert.equal(s.state.raw.calls.board.ok, true);
  const train = words(await s.render());
  assert.doesNotMatch(train, /UNREAD|too large/);
  assert.match(train, /#930200 Fixture car 930200/, 'Details draws the running train\'s cars');
  assert.match(train, /developers codex model-b high/, 'a Codex developer is named as Codex (#2600)');
  assert.doesNotMatch(train, /not read in this answer/);
});

// protects: [2255-7575cd] a train of 40 cars whose road events, #2230's waits among them, push the light status over the call
test('[2255-7575cd] a running train of 40 cars, each with its road events and a quota wait, alone fits the limit and draws as from the whole status', async (t) => {
  const { tools } = await server(t, product([[9310, 40, 'running']], { waited: true }));
  const full = await tools.call('status', {});
  const light = await tools.call('status', { light: true, train: 9310 });
  t.diagnostic(`whole ${bytes(full)} B; light ${bytes(light)} B`);
  assert.ok(bytes(light) < LIMIT, `got ${bytes(light)} B`);
  assert.ok(light.status.trains[0].cars.every((c) => c.events.some((e) => e.stage === 'tests_waiting' && e.detail === QUOTA)), "each car's newest run keeps its wait and reason");
  const views = (status) => allViews(rawOf(full, status)).details[9310];
  assert.deepEqual(views(light.status), views(full.status));
  assert.deepEqual([views(light.status).cars[0].effort, views(light.status).cars[0].effort_from], ['xhigh', 'set'], "a planned car's effort reaches the pane (#2600)");
  assert.deepEqual(views(light.status).cars.slice(0, 2).map((c) => c.road.steps.find((x) => x.name === 'tests').count), ['not run (waited too long, 8 min)', 'waiting (quota) 9 min']);
});

// protects: [2255-2228e3] with no train riding, Details showing the last arrived train with no cars read
test('[2255-2228e3] with no train riding, the pane asks for the newest arrived train at once and Details draws its cars', async (t) => {
  const { tools } = await server(t, product([[9302, 35, 'arrived'], [9298, 2, 'arrived']]));
  const s = session(readWith(tools));
  await s.open();
  assert.deepEqual(statusCalls(s).map((c) => c.args), [{ light: true }, { light: true, train: 9302 }], 'the first read carries no cars, so the shown train is asked for again');
  assert.deepEqual(carried(statusCalls(s)[1].data), [9302]);
  const text = words(await s.render());
  assert.match(text, /#9302 Product 9302/);
  assert.match(text, /#930201 Fixture car 930201/);
  assert.doesNotMatch(text, /not read in this answer/);
  await s.tick();
  assert.deepEqual(statusCalls(s).slice(2).map((c) => c.args), [{ light: true, train: 9302 }], 'a train already carried is asked for once');
});

// protects: [2255-9e3ad2] the Factory Center's status losing cars because a train was named without light
test('[2255-9e3ad2] without light the status is the whole snapshot, a train named or not, and a light read changes nothing in it', async (t) => {
  const { tools, world } = await server(t);
  const before = JSON.stringify(world.status);
  const light = await tools.call('status', { light: true, train: 9300 });
  assert.ok(light.status.trains.some((x) => x.head_only));
  assert.deepEqual((await tools.call('status', {})).status, world.status);
  assert.deepEqual((await tools.call('status', { train: 9301 })).status, world.status);
  assert.equal(JSON.stringify(world.status), before);
});
