// The Factory Center (#1260) on a small made-up record: what its page and a Claude Mod pane both rely on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import '../../lib/test-names.mjs';
import { loadSettings, REGISTRY } from '../../lib/settings.mjs';
import { indexOf, vnum } from '../../train/ops/core/base.mjs';
import { progressOf } from '../../train/status/progress.mjs';
import { carColumns, carTable, closeoutReviews, knownOf, ranPath, reviewsByReviewer, reviewTable, sizeOf } from '../../train/ops/core/cars.mjs';
import { diffItems, movedKeys } from '../../train/ops/core/diff.mjs';
import { allViews, lineView, trainDetail } from '../../train/ops/core/model.mjs';
import { guardList, guardView, QUALITY_GAPS, qualityDetail, qualityTrends, qualityView, reviewerTrends, rhythmView, TREND_TRAINS } from '../../train/ops/core/quality.mjs';
import { changedTrains, HEALTH_EVERY_MS, HEAVY, HEAVY_EVERY_MS, heavyPlan, mergeHeavy, readTrainQuality, refresh, refreshHeavy, refreshQuick } from '../../train/ops/core/refresh.mjs';
import { telemetryView } from '../../train/ops/core/telemetry.mjs';
import { planTrain, todoParts, todoRead, todoTasks, todoView } from '../../train/ops/core/todo.mjs';
import { closeoutHolds, namesTail, tailsView, triageItems } from '../../train/ops/core/triage.mjs';
import { mcpClient, STATUS_SERVER } from '../../train/ops/node/mcp-client.mjs';
import { NOT_SET, readTodo, todoPlace } from '../../train/ops/node/todo-source.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const OPS = path.join(here, '../../train/ops');
const raw = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/ops/raw.json'), 'utf8'));
const ARRIVED = 9102;
const LIMIT = 100_000; // a Claude Mod `Client` takes at most 100,000 characters of props
const size = (v) => JSON.stringify(v).length;
const HTML = /<\/(a|b|div|span|p|code|details|table|tr|td|summary)>|<(a|div|span|p|code|details|td|tr|table|br)\s+[a-z-]+=/i;
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const script = (dir, name, body) => {
  const file = path.join(dir, name);
  fs.writeFileSync(file, `#!${process.execPath}\n${body}`, { mode: 0o755 });
  return file;
};

test('every view is plain JSON with no HTML in it (a mod pane draws Markdown, not markup)', () => {
  const views = allViews(raw);
  const text = JSON.stringify(views);
  assert.equal(JSON.stringify(JSON.parse(text)), text);
  const tags = [];
  const walk = (v, at) => {
    if (typeof v === 'string') {
      if (HTML.test(v)) tags.push(`${at}: ${v.slice(0, 80)}`);
    } else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, `${at}.${k}`);
  };
  walk(views, 'views');
  assert.deepEqual(tags, []);
});

test('each view a mod would hand to one Client stays under 100,000 characters', () => {
  const ix = indexOf(raw);
  const sizes = { line: size(lineView(raw, ix)), triage: size(triageItems(raw, ix)), todo: size(todoView(raw)), quality: size(qualityView(raw, ix)), rhythm: size(rhythmView(raw, ix)), guard: size(guardList(raw, ix)) };
  for (const t of ix.trains) sizes[`detail #${t.train}`] = size(trainDetail(raw, t.train, ix));
  for (const b of ix.board.trains) sizes[`guard #${b.train}`] = size(guardView(raw, b.train, ix));
  const over = Object.entries(sizes).filter(([, n]) => n >= LIMIT);
  assert.deepEqual(over, [], JSON.stringify(sizes));
  assert.deepEqual(guardList(raw, ix).map((t) => t.n), [9104, 9103, 9102, 9101], 'the guard list, newest first');
});

test('the Dispatcher: arrived trains oldest first, then the running ones, then the next ones by version', () => {
  const l = lineView(raw);
  const versions = l.arrived.map((t) => vnum(t.version));
  assert.deepEqual(versions, [...versions].sort((a, b) => a - b));
  assert.ok(l.running.every((t) => t.state === 'running'));
  assert.ok(l.next.every((t) => ['ready', 'draft'].includes(t.state)));
  assert.ok(l.arrived.every((t) => t.state === 'arrived'));
  assert.equal(l.signal.running, l.running[0]?.n ?? null);
  assert.ok(l.meta.sources.length > 0 && l.meta.fetched_at);
  assert.equal(l.meta.todo.destination, raw.todo.destination, 'the configured place reaches the page');
});

// protects: a header that shows an older release's snapshot as the factory's own, or breaks on a status MCP that names no writer (#1414)
test('#1414 the meta names the snapshot\'s writer and its release, and an older one as such', () => {
  const withWriter = (/** @type {any} */ writer) => lineView({ ...raw, calls: { ...raw.calls, status: { ...raw.calls.status, data: { ...raw.calls.status.data, snapshot: { ...raw.calls.status.data.snapshot, writer } } } } }).meta.writer;
  assert.deepEqual(withWriter({ by: 'dispatcher', version: '0.7.31', sha: 'd3c67d7e', older: true, reader: '0.7.35' }), { by: 'dispatcher', version: '0.7.31', older: true });
  assert.deepEqual(withWriter({ by: 'heartbeat', version: '0.7.35', sha: null, older: false }), { by: 'heartbeat', version: '0.7.35', older: false });
  assert.equal(withWriter(undefined), null);
  assert.match(fs.readFileSync(path.join(OPS, 'index.html'), 'utf8'), /snapshot of \$\{hm\(m\.snapshot_at\)\}\$\{writerSaid\(m\.writer\)\}/);
});

test('a train in full: cars in their order, the critical path marked, reviews per reviewer', () => {
  const l = lineView(raw);
  const n = (l.running[0] ?? l.arrived.at(-1)).n;
  const d = trainDetail(raw, n);
  const places = d.cars.map((c) => c.place ?? 0);
  assert.deepEqual(places, [...places].sort((a, b) => a - b));
  const t = indexOf(raw).trainOf.get(n);
  assert.deepEqual(d.cars.filter((c) => c.critical).map((c) => c.n).sort(), [...new Set(t.critical_path ?? [])].filter((x) => t.cars.some((c) => c.car === x)).sort());
  assert.ok(d.progress.stages.some((g) => g.name === 'go') && d.progress.of > 0 && d.progress.pct >= 0 && d.progress.pct <= 100);
  assert.ok(['live', 'quiet', 'stalled', 'idle', 'unknown'].includes(d.liveness.level));
  assert.equal(trainDetail(raw, 999999), null);
});

test("triage: unique ids; a manual step's kind comes from the journal, never left as prose", () => {
  const items = triageItems(raw);
  assert.equal(new Set(items.map((i) => i.id)).size, items.length);
  const waiting = items.filter((i) => i.src === 'MCP waiting');
  assert.ok(waiting.length > 0);
  assert.ok(waiting.every((i) => ['manual', 'money', 'decision'].includes(i.kind) && /^\*\*[^*]+\*\* /.test(i.md)));
  assert.ok(items.some((i) => i.kind === 'todo' && !i.pull_only), 'the to-do list\'s "Waits for you" is on the board');
});

test("to-do: English labels over the list's own sections, the archive counted and not carried", () => {
  const t = todoView(raw);
  assert.ok(t.ok);
  const labels = t.sections.map((s) => s.label);
  for (const l of ['Waits for you', 'Candidates for cars', 'On the side']) assert.ok(labels.includes(l), l);
  const archive = t.sections.find((s) => s.label === 'Archive');
  assert.ok(!archive || (archive.items.length === 0 && archive.archived >= 0));
  assert.equal(todoView({}).ok, false);
});

test("quality: every train of the journal's board side by side, unknown figures null, never 0", () => {
  const q = qualityView(raw);
  assert.equal(q.trains.length, indexOf(raw).board.trains.length);
  for (const r of q.trains) assert.ok(r.cost === null || typeof r.cost === 'number');
  const running = q.trains.find((r) => r.state === 'running');
  if (running) assert.ok(running.cars >= running.cars_done);
});

test("a train's speed railgun did not read is unknown, never 0 lines an hour", () => {
  const rail = structuredClone(raw.calls.railgun);
  rail.data.trains.find((r) => r.train_issue === ARRIVED).speed = null;
  const r = { ...raw, calls: { ...raw.calls, railgun: rail } };
  assert.equal(qualityView(r).trains.find((t) => t.n === ARRIVED).lines_per_h, null);
  assert.equal(trainDetail(r, ARRIVED).speed.lines_per_h, null);
});

test('refresh: the heavy reads only when asked, missing, ageing, or for the trains that moved', () => {
  const now = Date.parse('2026-11-17T12:00:00Z');
  const prev = { calls: { board: { ok: true } }, heavy_at: new Date(now - 60_000).toISOString() };
  assert.equal(heavyPlan({ prev, mode: 'full', changed: [], now }).all, true);
  assert.equal(heavyPlan({ prev: null, mode: 'auto', changed: [], now }).all, true);
  assert.equal(heavyPlan({ prev: { ...prev, heavy_at: new Date(now - HEAVY_EVERY_MS).toISOString() }, mode: 'auto', changed: [], now }).all, true);
  assert.deepEqual(heavyPlan({ prev, mode: 'auto', changed: [1192], now }), { all: false, trains: [1192], why: 'moved: #1192' });
  assert.deepEqual(heavyPlan({ prev, mode: 'auto', changed: [], now }), { all: false, trains: [], why: 'health older than a minute', health: true });
  assert.deepEqual(heavyPlan({ prev: { ...prev, health_at: new Date(now - HEALTH_EVERY_MS + 1000).toISOString() }, mode: 'auto', changed: [], now }), { all: false, trains: [], why: 'nothing moved' });
});

test('health and the notifications: read once each with every heavy read, their moment kept over a quick one', async () => {
  const calls = [];
  const fake = async (name) => (calls.push(name), raw.calls[name] ?? { ok: true, data: {}, ms: 1 });
  const quick = await refreshQuick(fake, { ...raw, heavy_at: new Date().toISOString(), health_at: null });
  assert.deepEqual([calls.includes('health'), quick.heavy_due?.why], [false, 'health older than a minute']);
  const patch = await refreshHeavy(fake, quick, { now: Date.parse('2026-11-17T12:00:00Z') });
  assert.deepEqual(['health', 'notifications'].map((n) => calls.filter((c) => c === n).length), [1, 1]);
  const merged = mergeHeavy(quick, patch);
  assert.equal(merged.health_at, '2026-11-17T12:00:00.000Z');
  assert.equal((await refreshQuick(fake, merged)).health_at, merged.health_at);
});

// protects: an older arrived train's saved ride check is dropped, since nothing reads it again (#1497)
test('a quick read keeps ride checks only for the running train and the newest arrived one', async () => {
  const card = { ok: false, error: 'telemetry', ms: 1 }, status = { ok: true, data: { status: { trains: [{ train: 1, state: 'running', version: '0.9.2', cars: [] }, { train: 2, state: 'arrived', version: '0.9.1', cars: [] }, { train: 3, state: 'arrived', version: '0.9.0', cars: [] }] } }, ms: 1 };
  assert.deepEqual(Object.keys((await refreshQuick(async (name) => (name === 'status' ? status : { ok: true, data: {}, ms: 1 }), { ...raw, heavy_at: new Date().toISOString(), calls: { ...raw.calls, status, ride_check: { 1: card, 2: card, 3: card } } })).calls.ride_check), ['1', '2']);
});

/** A status whose running train's first car moved, and a fake MCP that records what it was asked. */
function movedWorld(extra = {}) {
  const status = raw.calls.status.data;
  const moved = structuredClone(status);
  const t = moved.status.trains.find((x) => x.state === 'running') ?? moved.status.trains[0];
  t.cars[0].state = t.cars[0].state === 'merged' ? 'ready' : 'merged';
  const calls = [];
  const fake = async (name, args) => {
    calls.push(args?.train ? `${name}#${args.train}` : name);
    if (name === 'status') return { ok: true, data: moved, ms: 1 };
    if (name === 'train_figures') return { ok: true, data: { train: args.train, board: { trains: [{ train: args.train, cars: [] }] }, ride_check: { rungs: [], verdict: 'x' }, cost_per_car: { cars: [] }, review_yield: { reviewers: [] }, railgun: { why: 'the journal is down' }, car_facts: { cars: [], train_reviewers: [] } }, ms: 1 };
    return { ok: true, data: raw.calls[name]?.data ?? { rungs: [], verdict: 'x', ...extra }, ms: 1 };
  };
  return { status, moved, t, calls, fake };
}

test("refresh: a car that moved re-reads that train's figures in one read; nothing else heavy is called", async () => {
  const { status, moved, t, calls, fake } = movedWorld();
  assert.deepEqual(changedTrains(status.status, moved.status), [t.train]);
  const next = await refresh(fake, { ...raw, heavy_at: new Date().toISOString() }, { mode: 'auto' });
  assert.ok(calls.includes(`train_figures#${t.train}`) && calls.includes(`findings#${t.train}`), calls.join(' '));
  assert.ok(!calls.some((c) => /^(board|railgun|review_yield|ride_check|cost_per_car)/.test(c)), calls.join(' '));
  assert.ok(next.calls.railgun.kept_from);
  assert.deepEqual(next.changed, [t.train]);
  const q = next.calls.train_quality[t.train];
  assert.deepEqual([q.review_yield.ok, q.car_facts.ok, q.railgun.ok, q.railgun.error], [true, true, false, 'the journal is down'], "a part's { why } is that part's error");
  assert.equal(next.calls.ride_check[t.train].data.verdict, 'x');
  assert.ok(next.calls.board.data.trains.some((x) => x.train === t.train && x.cars.length === 0), "the moved train's fresh board row");
});

test('refresh: a full read takes the trends in one railgun read and the quality tools once each', async () => {
  const { calls, fake } = movedWorld({ reviewers: [], cars: [] });
  const next = await refresh(fake, raw, { mode: 'full' });
  const arrived = indexOf(raw).arrived.filter((t) => t.kind === 'standard').map((t) => t.train);
  assert.equal(calls.filter((c) => c.startsWith('railgun')).length, 2, `the speed and the trends: ${calls.join(' ')}`);
  for (const name of ['scorecard', 'compute_costs', 'tests_trend', 'coverage', 'flaky_files', 'slowest_files', 'static_analysers']) assert.equal(calls.filter((c) => c === name).length, 1, name);
  assert.ok(arrived.every((n) => next.calls.rail_by_train[n]?.ok) && !next.calls.rail_by_train[9102], 'each arrived standard train its own railgun answer, the cart #9102 none (#1864)');
});

test("readTrainQuality: one train_figures read and its findings, each part kept as its tool's answer", async () => {
  const asked = [];
  const tool = async (name, args) => {
    asked.push(name);
    if (name === 'findings') return { ok: true, data: { findings: [{ severity: 'P3', title: 'b' }, { severity: 'P1', title: 'a', car_issue: 7 }] }, ms: 1 };
    return { ok: true, data: { board: { trains: [] }, ride_check: { rungs: [], verdict: 'arrived' }, cost_per_car: { cars: [{ car: 7, test_cost_usd: 1 }] }, review_yield: { reviewers: [] }, railgun: { trains: [], cars: [] }, car_facts: { why: 'v_pr_size is missing' } }, ms: 3 };
  };
  const r = await readTrainQuality(tool, { calls: {} }, ARRIVED, { now: 0 });
  assert.deepEqual(asked.sort(), ['findings', 'train_figures']);
  const q = r.calls.train_quality[ARRIVED];
  assert.deepEqual([q.car_facts.ok, q.car_facts.error, q.railgun.ok], [false, 'v_pr_size is missing', true]);
  assert.ok(r.calls.costs_by_train[ARRIVED].ok && r.calls.ride_check[ARRIVED].ok);
  const d = qualityDetail({ ...raw, calls: { ...raw.calls, train_quality: r.calls.train_quality } }, ARRIVED);
  assert.deepEqual(d.findings.rows.map((x) => x.severity), ['P1', 'P3'], 'the most severe first');
});

test('diff: new and gone items between two looks; moved trains and cars as keys', () => {
  const a = [{ id: 'x', md: '**a** one' }, { id: 'y', md: 'two' }];
  const b = [{ id: 'y', md: 'two' }, { id: 'z', md: 'three' }];
  assert.deepEqual(diffItems(null, a).fresh, []);
  const d = diffItems(diffItems(null, a).seen, b);
  assert.deepEqual(d.fresh, ['z']);
  assert.deepEqual(d.gone.map((g) => g.id), ['x']);
  assert.equal(d.gone[0].text, 'a one');
  const before = { 5: { state: 'running', cars_done: 1, tail: false, cars: [{ n: 9, state: 'planned' }] } };
  const after = { 5: { state: 'running', cars_done: 2, tail: false, cars: [{ n: 9, state: 'merged' }] } };
  assert.deepEqual(movedKeys(before, after), ['t:5', 'c:5:9']);
});

test('quality: trends over arrived trains oldest first, and each train opened under 100,000 characters', () => {
  const trends = qualityTrends(raw);
  assert.ok(trends.length >= 8 && trends.every((s) => s.points.length > 0));
  const vs = trends[0].points.map((p) => vnum(p.version));
  assert.deepEqual(vs, [...vs].sort((a, b) => a - b));
  for (const b of indexOf(raw).board.trains) {
    const d = qualityDetail(raw, b.train);
    assert.ok(d && JSON.stringify(d).length < LIMIT);
    assert.equal(d.cars.length, b.cars.length);
  }
  assert.deepEqual(QUALITY_GAPS.map((g) => g.view), ['v_costs (its billing rows)', 'v_gemini_reconcile'], 'only what no tool serves: the bill and its reconciliation');
  assert.ok(QUALITY_GAPS.every((g) => g.why));
});

// protects: the Dispatcher counting a train's progress by stage rules of its own again, drifting from tw's (#1323)
test("#1323 the Dispatcher's progress is the snapshot's, and its core has no stage rules", () => {
  assert.doesNotMatch(fs.readFileSync(path.join(OPS, 'core', 'base.mjs'), 'utf8'), /stagesOf|CLOSEOUT_GROUPS|markRunning|onMainDot|manualStage/);
  const ix = indexOf(raw);
  for (const t of ix.trains) {
    assert.deepEqual(t.progress, progressOf(t, { mainVersion: ix.S.deployment.versions.main.version, now: raw.fetched_at }), `#${t.train}: the fixture's progress is the snapshot writer's`);
    const d = trainDetail(raw, t.train, ix);
    assert.deepEqual([d.progress.done, d.progress.of, d.progress.pct, d.progress.current, d.pct], [t.progress.done, t.progress.of, t.progress.pct, t.progress.current, t.progress.pct], `#${t.train}`);
    assert.deepEqual(d.progress.stages.map((g) => [g.name, g.dots.length, g.count ?? null]), t.progress.stages.map((g) => [g.name, [...g.dots].length, g.count ?? null]));
  }
  const manual = trainDetail(raw, ARRIVED, ix).progress.stages.find((g) => g.name === 'manual');
  assert.deepEqual([manual.dots, manual.icons], [['doing'], ['🔧']], 'each needed kind with its icon, the open one under way once the train arrived');
  const older = structuredClone(raw);
  for (const t of older.calls.status.data.status.trains) delete t.progress;
  const v = allViews(older);
  assert.ok(Object.values(v.details).every((d) => d.progress === null), 'a snapshot written before progress: not read');
  assert.ok([...v.line.running, ...v.line.arrived].every((t) => t.pct === null), 'never 0%');
});

test('the car table: reviewer columns named from the data, a reviewer failing on most cars said once', () => {
  const ix = indexOf(raw);
  const t = ix.trains.find((x) => x.cars.some((c) => c.review?.verdicts?.length));
  const tb = carTable(raw, t);
  const named = new Set(t.cars.flatMap((c) => (c.review?.verdicts ?? []).map((v) => String(v.reviewer).replace(/_agentic$/, ''))));
  assert.deepEqual(new Set(tb.reviewers.map((r) => r.who)), named);
  for (const r of tb.reviewers) assert.equal(r.failing, r.failed > 0 && r.failed >= r.cars / 2);
  assert.ok(tb.reviewers.some((r) => r.failing && r.why === 'quota'), 'the failing reviewer and its reason, once');
  assert.equal(tb.cars.length, t.cars.length);
});

test("usage: the windows and reserves from the snapshot's machine facts; one not read says why", () => {
  const u = allViews(raw).usage;
  assert.deepEqual([u.ok, u.five.left_pct, u.five.reserve_pct, u.five.below_reserve, u.week.left_pct, u.lanes, u.read_at], [true, 70, 15, false, 40, 1, '2026-11-17T11:58:00.000Z']);
  const s = structuredClone(raw);
  s.calls.status.data.status.machine = { ...s.calls.status.data.status.machine, windows: null, windows_why: 'an API key has no usage window' };
  assert.deepEqual(allViews(s).usage, { ok: false, error: 'an API key has no usage window', read_at: null });
  delete s.calls.status.data.status.machine;
  assert.match(allViews(s).usage.error, /no machine facts yet/);
});

// protects: #1478 an amber or info finding on the strip, or its count lost; #1527 the journal's store dropped
test('a red finding on a fixture shows in the strip and the inbox; amber and info only counted, for the Inbox', () => {
  const s = structuredClone(raw);
  const red = { id: 'journal:-', signal: 'journal', severity: 'red', what: 'the journal cannot be read', since: '2026-11-17T11:30:00.000Z', link: 'https://example.org/journal', source: 'trains_latest' };
  s.calls.health.data.findings.unshift(red);
  s.calls.notifications.data.notifications.unshift({ notification_id: 'health-told:journal:-', recorded_at: '2026-11-17T11:31:00.000Z', source: 'health-told', kind: 'health', severity: 'action', train_issue: null, car_issue: null, text: '🔴 health: the journal cannot be read', link: red.link, pushed: false });
  const v = allViews(s);
  assert.deepEqual([v.health.findings.map((f) => f.severity), v.health.elsewhere], [['red'], { amber: 1, info: 1 }]);
  assert.deepEqual(allViews(raw).health.findings, []);
  s.calls.status.data.status.sources.journal.store = 'bigquery';
  assert.equal(allViews(s).line.meta.sources.find((x) => x.name === 'journal').store, 'bigquery');
  assert.deepEqual([v.health.findings[0].what, v.health.findings[0].since, v.health.findings[0].link, v.health.read_at], [red.what, red.since, red.link, s.health_at]);
  assert.deepEqual([v.inbox.items[0].severity, v.inbox.items[0].md, v.inbox.items[0].pushed, v.inbox.items.length], ['action', '🔴 health: the journal cannot be read', false, 3]);
  assert.deepEqual(v.health.checked.find((c) => c.signal === 'probe_down'), { signal: 'probe_down', ok: null, why: 'no probe target is set', applies: true }, 'a signal not read is said, never a pass');
  s.calls.health = { ok: false, error: 'not fetched yet', ms: 0 };
  assert.deepEqual([allViews(s).health.ok, allViews(s).health.error], [false, 'not fetched yet']);
});

test('car columns: one ordered list with a width each; the car never drops; a failing reviewer drops before a working one', () => {
  const cols = carColumns([{ who: 'sonnet', failing: false, failed: 0, cars: 3 }, { who: 'kimi', failing: true, failed: 3, cars: 3, why: 'quota' }]);
  const by = Object.fromEntries(cols.map((c) => [c.key, c]));
  assert.equal(by.car.min_px, 0);
  assert.equal(by.state.min_px, 0);
  assert.ok(by['rev:kimi'].min_px > by['rev:sonnet'].min_px);
  assert.ok(by.size.min_px > by.go_to_merged.min_px && by.go_to_merged.min_px > by.rg.min_px);
  assert.equal(by.reviews.max_px, by['rev:sonnet'].min_px, 'the folded reviews appear exactly where the reviewer columns go');
  assert.ok(cols.every((c) => c.min_cols === (c.min_px ? Math.round(c.min_px / 7.5) : 0)));
  assert.deepEqual([sizeOf('about 40 code lines').lines, sizeOf('about 50 code lines (re-estimated)').lines, sizeOf('large').large, sizeOf('refused').refused, sizeOf(null).lines], [40, 50, true, true, null]);
});

test('triage: a close-out held only by steps already on the board is no second card; other holds are said by kind, once', () => {
  const holds = ['1109:m2 "the Linux acceptance again" open', '1109:m1 "copies" is of kind other, outside the allowed kinds', '1109:m2 "the Linux acceptance again" is of kind other, outside the allowed kinds', 'step 6 open'];
  assert.deepEqual(closeoutHolds(['749:m5 "rehearsal" open'], new Set(['749:m5'])), []);
  assert.deepEqual(closeoutHolds(['7.1 "device check" open'], new Set(['1216:7.1'])), [], 'a step named without its train is the same step');
  const rest = closeoutHolds(holds, new Set(['1109:m2']));
  assert.equal(rest.length, 2);
  assert.match(rest[0].md, /2 steps of kind `other`, outside the allowed kinds \(1109:m1, 1109:m2\)/);
  assert.equal(rest[1].md, 'step 6 open');
  const items = triageItems(raw);
  const closeouts = items.filter((i) => i.kind === 'closeout');
  assert.ok(closeouts.length > 0 && closeouts.every((i) => /also held by/.test(i.md)));
  assert.ok(!items.some((i) => i.id.endsWith(':telemetry')), 'telemetry off by choice is ⚪, not a card');
  assert.ok(items.some((i) => i.id === 'rc:9101:release'), 'another failed rung is a card');
});

// protects: the page shows the ride check's own verdict and its ⚪ rung, with no telemetry workaround of its own (#1419)
test('ride: telemetry off by choice is the factory\'s ⚪ and its verdict, read as they come', () => {
  const ride = trainDetail(raw, 9102).ride;
  assert.equal(ride.verdict, 'arrived');
  assert.deepEqual(ride.other.map((r) => [r.mark, r.rung, r.neutral]), [['⚪', 'telemetry', true]]);
  assert.ok(!('verdict_said' in ride));
  assert.ok(!allViews(raw).gaps.some((g) => g.includes('Telemetry')));
});

test('triage 4: a step keeps its own kind; a step the close-out calls outside the allowed kinds is flagged by that, not by a list here', () => {
  const items = triageItems(raw).filter((i) => i.src === 'MCP waiting');
  assert.ok(items.some((i) => i.step_kind), 'some step has its kind from the journal');
  const ix = indexOf(raw);
  const said = (ix.depot?.trains ?? []).flatMap((t) => t.closeout?.holds ?? []).filter((h) => /outside the allowed kinds/.test(h)).map((h) => h.split(' ')[0]);
  assert.ok(items.some((i) => i.kind_outside));
  for (const i of items) if (i.kind_outside) assert.ok(said.some((id) => i.id.endsWith(id)));
});

test("to-do 7: title and whose from the list's own marks", () => {
  assert.deepEqual(todoParts('**Доступ коллегам** (#392) … *(Maria)*', 'Maria').whose, 'owner');
  assert.equal(todoParts('**X** … *(Maria)*').whose, null, "no name the code knows: the owner is the list's own");
  assert.equal(todoParts('**X** … *(Maria)*', 'maria').whose, 'owner', 'the name in any case');
  assert.deepEqual(todoParts('**X** … **Чьё:** сессия — груминг и гриль; go — Maria.', 'Maria').whose, 'both');
  assert.deepEqual(todoParts('**[rt#1253](https://x) Train Cockpit** … **Чьё:** сессия').title, 'rt#1253 Train Cockpit');
  assert.equal(todoParts('plain text').whose, null);
  assert.equal(todoView(raw).owner, 'Maria');
});

test('C: the close-out reviews of a train, named from the data', () => {
  const t = indexOf(raw).trainOf.get(ARRIVED);
  const c = closeoutReviews(raw, t);
  assert.equal(c.state, 'run');
  assert.ok(c.reviewers.length >= 2 && c.reviewers.every((r) => r.model && r.reviews > 0));
  assert.equal(closeoutReviews({}, { train: 1, state: 'running', closeout: null }).state, 'not read');
});

test("a manual step's card says where it is written in full (its id's issue), whether its words are short, and its train's tail", () => {
  const items = triageItems(raw).filter((i) => i.src === 'MCP waiting');
  for (const i of items) {
    const id = /^w:\d+:(.+)$/.exec(i.id)[1];
    assert.equal(i.context.where?.issue, Number(id.split(':')[0]));
    assert.ok(i.context.tail.some((x) => x.me), "the step itself is in its train's tail");
  }
  assert.ok(items.some((i) => i.context.short), 'the snapshot keeps a step in a few words: some are cut');
});

// protects: a step card's command runs as copied; no other card offers manual-step --done (#1276)
test("My triage: each card names its source and how it closes; only a journal step's card offers manual-step, complete", () => {
  const items = triageItems({ ...raw, system: '/opt/my rt' });
  assert.ok(items.every((i) => i.resolve?.source && i.resolve.how), 'every card says where it comes from and how it closes');
  const step = items.find((i) => i.id === 'w:9102:9112:7.1');
  assert.equal(step.resolve.command, "node '/opt/my rt/train/manual-step.mjs' --train 9102 --done 9112:7.1");
  assert.equal(step.resolve.issue, 9112, 'where the step is written in full');
  const others = items.filter((i) => !i.step_id);
  assert.ok(others.length && others.every((i) => !/manual-step/.test(i.resolve.command ?? '')));
  assert.ok(items.filter((i) => i.kind === 'todo').every((i) => i.resolve.command === null && i.resolve.source.includes(i.section)));
  const unread = triageItems(raw).find((i) => i.id === step.id).resolve;
  assert.equal(unread.command, null, 'no system path, no half a command');
  assert.match(unread.how, /path is unread/);
});

// protects: the car charts read the GO chain as the car table does, not the board's field names (#1276)
test("the car charts are named by the GO chain: GO → ready and ready → merged", () => {
  const charts = allViews(raw).car_charts;
  assert.deepEqual(charts.slice(0, 2).map((c) => [c.key, c.label, c.unit]), [['dev_min', 'GO → ready', 'min'], ['release_min', 'ready → merged', 'min']]);
  const d = qualityDetail(raw, ARRIVED);
  assert.ok(charts.every((c) => d.metrics.some((m) => m.key === c.key)), "every chart reads a figure the train's detail carries");
});

test("the train's reviewers in one table: by stage, the close-out first; unread figures null with their journal source named", () => {
  const rt = reviewTable(raw, indexOf(raw).trainOf.get(ARRIVED));
  assert.ok(rt.rows.length >= 3);
  const stages = rt.rows.map((r) => r.stage);
  assert.equal(stages[0], 'close-out');
  assert.deepEqual(stages, [...stages].sort((a, b) => ({ 'close-out': 0, cars: 1 })[a] - ({ 'close-out': 0, cars: 1 })[b]));
  assert.ok(!stages.includes('grill'), "a plan's grill is not the train's work");
  assert.ok(rt.rows.every((r) => r.seconds === null && r.files === null && r.unique === null));
  assert.ok(rt.gaps.unique.includes('unique_real'));
  assert.equal(rt.rows.find((r) => r.who === 'sonnet').to_backlog, 1, 'its finding sent to the backlog');
});

/** train_figures' car_facts of the arrived train: two cars read, the third with no merged PR measured. */
function withFacts() {
  const run = (reviewer, model, [seconds, read, unique], scope = 'car') => ({ reviewer, scope, model, runs: 1, rounds: [1], seconds, changed_read: read, changed_files: 4, unique_real: unique, unique_real_critical: 0, kept: 1 });
  const cars = [
    { car: 9123, prs: [1], size: { bare_code_lines: 120, bare_partial: false, large: false }, developer: { model: 'opus-x', effort: 'high', set_model: null, set_effort: 'medium' }, reviewers: [run('sonnet', 'model-s', [300, 3, 1]), run('kimi_agentic', 'model-k', [120, 2, 0]), run('sonnet', 'model-s', [null, null, null])], why: {} },
    { car: 9124, prs: [2], size: { bare_code_lines: 40, bare_partial: true, large: false }, developer: { model: null, effort: null, set_model: null, set_effort: 'low' }, reviewers: [run('sonnet', 'model-s', [180, 4, 2])], why: {} },
    { car: 9125, prs: [], size: null, developer: {}, reviewers: [], why: { size: 'no merged PR of it is in v_pr_size' } },
  ];
  const facts = { ok: true, data: { train: ARRIVED, cars, train_reviewers: [run('claude close-out', 'model-c', [600, null, 3], 'close-out'), run('codex grill', 'model-g', [60, null, 1], 'planning')] } };
  return { ...raw, calls: { ...raw.calls, train_quality: { [ARRIVED]: { car_facts: facts } } } };
}

test("the car table from train_figures: the measured size beside the estimate, each car's model and effort, its reviews' time, files read and unique findings", () => {
  const r = withFacts();
  const tb = carTable(r, indexOf(r).trainOf.get(ARRIVED));
  const by = Object.fromEntries(tb.cars.map((c) => [c.n, c]));
  assert.deepEqual([by[9123].measured.lines, by[9124].measured.partial, by[9125].measured.lines, by[9125].measured.why], [120, true, null, 'no merged PR of it is in v_pr_size']);
  assert.deepEqual([by[9123].model, by[9123].model_own, by[9123].effort, by[9124].effort], ['opus-x', true, 'high', 'low'], 'as got, else as set');
  assert.equal(by[9124].model, tb.model, "no record of its own: the train's model");
  assert.deepEqual([by[9123].review_min, by[9123].files_read, by[9123].files_of, by[9123].unique], [7, 5, 8, 1], 'a run whose reads are unknown counts in neither side of files read');
  assert.deepEqual([by[9125].review_min, by[9125].unique], [null, null], 'no review run is unknown, never 0');
  assert.deepEqual([tb.totals.unique, tb.totals.measured, tb.facts_read], [3, 160, true]);
  assert.ok(['measured', 'review_min', 'files', 'unique'].every((k) => tb.columns.some((c) => c.key === k)));
  const rt = Object.fromEntries(reviewTable(r, indexOf(r).trainOf.get(ARRIVED)).rows.map((x) => [`${x.who} ${x.stage}`, x]));
  assert.deepEqual([rt['sonnet cars'].seconds, rt['sonnet cars'].files, rt['sonnet cars'].unique, rt['claude close-out'].unique, rt['claude close-out'].files], [480, 7, 3, 3, null]);
  assert.equal(qualityDetail(r, ARRIVED).models.find((m) => m.who === 'kimi').unique, 0);
});

test('the Telemetry tools: each section from its tool, an unread one with its reason, every view under 100,000 characters', () => {
  const ok = (data) => ({ ok: true, data, ms: 1 });
  const big = (n, f) => Array.from({ length: n }, (_, i) => f(i));
  const calls = {
    ...raw.calls,
    scorecard: ok({ trains: big(40, (i) => ({ train_issue: 9000 + i, release_version: `0.7.${i}`, cars: 3, merged: 3, coverage_lines_pct: 80 - i, coverage_lines_pct_worse: i % 2 === 1, eslint_findings: i, eslint_findings_worse: false })) }),
    tests_trend: ok({ days: [{ day: '2026-11-18', runs: 4, passed: 3, pass_rate: 0.75, median_wall_seconds: 300, cost_usd: 1.2 }, { day: '2026-11-17', runs: 2, passed: 2, pass_rate: 1, median_wall_seconds: null, cost_usd: null }] }),
    flaky_files: ok({ files: big(500, (i) => ({ path: `ci/test/f${i}.test.mjs`, suite: 'node', flaky_commits: 2, failed_runs: 1, passed_runs: 1 })) }),
    compute_costs: ok({ rows: [{ grain: 'train', train_issue: 9102, runs: 5, failed_runs: 1, build_seconds: 600, cost_usd: 0.5 }, { grain: 'car', train_issue: 9102, car_pr: 3, runs: 2 }] }),
    static_analysers: ok({ branch: 'main', run_id: 'r1', findings: [{ tool: 'eslint', kind: 'tool', status: 'ok', count: 3 }, { tool: 'eslint', kind: 'rule', rule: 'a', count: 3, failed: true }, { tool: 'eslint', kind: 'rule', rule: 'b', count: 0, failed: false }, { tool: 'knip', kind: 'tool', status: 'not-run', reason: 'not installed' }] }),
    coverage: { ok: false, error: 'v_coverage_trend: not found', ms: 1 },
  };
  const T = telemetryView({ ...raw, calls });
  assert.deepEqual([T.scorecard.rows.length, T.scorecard.rows[1].worse, T.scorecard.rows[0].cells.coverage_lines_pct.v], [40, ['lines covered'], 80]);
  assert.deepEqual(T.tests.rows.map((d) => [d.day, d.pass_pct, d.wall_s]), [['2026-11-17', 100, null], ['2026-11-18', 75, 300]], 'oldest first, unknown null');
  assert.deepEqual([T.coverage.ok, T.coverage.error, T.slowest.error], [false, 'v_coverage_trend: not found', 'not fetched (press Full)']);
  assert.deepEqual(T.compute.rows.map((r) => [r.n, r.minutes, r.usd]), [[9102, 10, 0.5]], 'per train only');
  assert.deepEqual(T.analysers.rows.map((t) => [t.tool, t.status, t.rules, t.over]), [['eslint', 'ok', 2, 1], ['knip', 'not-run', 0, 0]]);
  assert.equal(T.flaky.rows.length, 20);
  assert.ok(size(T) < LIMIT && size(allViews({ ...raw, calls }).quality_tools) < LIMIT);
});

test("car columns: effort per car and the train's model, drawn only where the table is wide", () => {
  const by = Object.fromEntries(carColumns([]).map((c) => [c.key, c]));
  assert.ok(by.effort.min_px >= 900 && by.model.min_px > by.effort.min_px);
  const ix = indexOf(raw);
  const t = ix.trainOf.get(ARRIVED);
  const withRail = { ...raw, calls: { ...raw.calls, train_quality: { [ARRIVED]: { railgun: { ok: true, data: { cars: t.cars.map((c, i) => ({ car_issue: c.car, developer_effort: i % 2 ? 'high' : 'medium' })) } } } } } };
  const tb = carTable(withRail, t);
  assert.deepEqual(tb.cars.slice(0, 2).map((c) => c.effort), ['medium', 'high'], 'effort per car, from railgun');
  assert.ok(carTable(raw, t).cars.every((c) => c.effort === null), 'unread is unknown');
  assert.ok(tb.cars.every((c) => c.model === ix.trainOf.get(ARRIVED).roles?.developers?.model));
});

test('to-do as what to do: open items only, prose apart, a nested item inside its parent, every card with a title', () => {
  const tt = todoTasks(raw);
  assert.ok(tt.ok && tt.open > 0);
  const labels = tt.sections.map((s) => s.label);
  assert.ok(!labels.includes('Archive') && !labels.includes('Where we are going') && !labels.includes('How the list is kept'));
  assert.ok(tt.about.some((a) => a.label === 'Where we are going'));
  const all = tt.sections.flatMap((s) => s.items.flatMap((i) => [i, ...i.children]));
  assert.ok(all.every((i) => i.title && typeof i.gist === 'string' && i.md));
  const view = todoView(raw);
  const openTop = view.sections.filter((s) => !['Archive', 'Intro', 'How the list is kept', 'Where we are going'].includes(s.label)).flatMap((s) => s.items.filter((i) => !i.done));
  assert.equal(all.length, openTop.length, 'every open item is shown once, nested or not');
  assert.ok(tt.sections.some((s) => s.items.some((i) => i.children.length)), 'a nested item sits in its parent');
  assert.ok(tt.done_hidden > 0);
  assert.equal(tt.destination, raw.todo.destination);
});

// protects: an unread, missing or malformed list on the To-do tab as an empty one, or its place lost on a failed read (#1298)
test("the status MCP's todo answer on the tab: a list read, an empty one, or why not, the place kept", () => {
  const answer = (state, more = {}) => ({ ok: true, ms: 3, data: { place: 'git origin rt/todo TODO.md', kind: 'git', state, why: state === 'listed' || state === 'empty' ? null : `${state} why`, url: null, updated_at: '2026-11-19T10:00:00Z', ...more } });
  const listed = todoRead(answer('listed', { body: '## Candidates for cars\n- [ ] **One**\n', archived: [{ title: 'Candidates for cars', items: [{}, {}] }] }));
  assert.deepEqual([listed.ok, listed.destination, listed.data.updatedAt, listed.data.archived], [true, 'git origin rt/todo TODO.md', '2026-11-19T10:00:00Z', 2]);
  const tt = todoTasks({ ...raw, todo: listed });
  assert.deepEqual([tt.ok, tt.open, tt.done_hidden], [true, 1, 2], 'the archive file counted among the done, not shown');
  const empty = todoRead(answer('empty', { body: '## Candidates for cars\n', archived: [] }));
  assert.deepEqual([empty.ok, todoTasks({ ...raw, todo: empty }).open], [true, 0]);
  for (const state of ['missing', 'malformed', 'unavailable', 'none']) assert.deepEqual(((r) => [r.ok, r.state, r.error, r.destination])(todoRead(answer(state))), [false, state, `${state} why`, 'git origin rt/todo TODO.md'], state);
  const down = todoRead({ ok: false, error: 'the MCP server exited', ms: 1 }, 'git origin rt/todo TODO.md');
  assert.deepEqual([down.ok, down.error, down.destination, todoView({ todo: down }).ok], [false, 'the MCP server exited', 'git origin rt/todo TODO.md', false]);
});

test('the next trains from the to-do: order, estimate, and the train each already is', () => {
  const tt = todoTasks(raw);
  const next = tt.sections.find((x) => x.kind === 'trains');
  assert.ok(next && next.items.length > 0 && next.items.every((c) => 'order' in c && c.estimate));
  const ix = indexOf(raw);
  const named = ix.trains.find((x) => x.short_name && x.short_name.length > 6);
  const byName = planTrain(ix, { title: `9. ${named.short_name.replace(/ /, ' «')}», step 1`, md: '(~10 вагонов, ~$110)' });
  assert.equal(byName.train?.n, named.train);
  assert.deepEqual([byName.order, byName.estimate.cars, byName.estimate.usd], ['9', '~10', '~$110']);
  const byNumber = planTrain(ix, { title: `0. Manual tail rt#${named.train}`, md: `**0. Manual tail rt#${named.train}** …` });
  assert.equal(byNumber.train?.matched, 'number');
  assert.equal(planTrain(ix, { title: '3. Nothing like it', md: '(1–2 вагона, ~$20)' }).train, null);
});

test("a reviewer's verdicts are summed over the rounds, not the last round's 0/0/0", () => {
  const r = reviewsByReviewer([{ reviewer: 'sonnet', round: 1, kept: 1, real: 1, false: 0 }, { reviewer: 'sonnet', round: 2, kept: 0, real: 0, false: 0 }, { reviewer: 'kimi_agentic', round: 1, failed: 'quota' }], (x) => x.replace(/_agentic$/, ''));
  assert.deepEqual([r.sonnet.kept, r.sonnet.real, r.sonnet.false, r.sonnet.rounds.length, r.sonnet.failed], [1, 1, 0, 2, null]);
  assert.deepEqual([r.kimi.failed, r.kimi.real], ['quota', null]);
  const mixed = reviewsByReviewer([{ reviewer: 'x', round: 1, failed: 'balance' }, { reviewer: 'x', round: 2, kept: 2, real: 1, false: 1 }]);
  assert.deepEqual([mixed.x.failed, mixed.x.real], [null, 1], 'a failed round does not hide a round that ran');
});

test("the backlog: a car's P3 findings sent as known issues, by reviewer, severity and issue", () => {
  const k = knownOf({ events: [{ stage: 'known_issue_filed', reviewer: 'sonnet', detail: 'train #1192 · SK1 · P3 · #1225', at: 'x' }, { stage: 'merged' }] });
  assert.deepEqual(k, [{ reviewer: 'sonnet', finding: 'SK1', severity: 'P3', issue: 1225, at: 'x' }]);
  const ix = indexOf(raw);
  const t = ix.trains.find((x) => x.cars.some((c) => (c.events ?? []).some((e) => e.stage === 'known_issue_filed')));
  const tb = carTable(raw, t);
  assert.ok(tb.backlog.count > 0 && tb.backlog.issues.length > 0);
});

test('reviewer trends: each reviewer over the trains, the close-out first', () => {
  const rt = reviewerTrends(raw);
  assert.ok(rt.trains.length > 0 && rt.reviewers.length > 0);
  assert.equal(rt.reviewers[0].stage, 'close-out');
  assert.ok(rt.reviewers.every((r) => r.real.length === rt.trains.length));
});

test('models on a train and over the trains: engaged reviewers only', () => {
  const d = qualityDetail(raw, ARRIVED);
  assert.ok(d.models.length > 0 && d.models.every((m) => m.reviews > 0 && m.found >= m.real && m.unique === null));
  assert.ok(reviewerTrends(raw).reviewers.every((r) => r.reviews > 0), 'a reviewer that never ran is not drawn');
});

test('the quality of a ride: no grill anywhere, and the newest ten trains in the trends and the models over the trains', () => {
  const rt = reviewerTrends(raw);
  assert.ok(rt.trains.length <= TREND_TRAINS && rt.reviewers.every((r) => !/grill/i.test(r.reviewer)));
  assert.ok(qualityTrends(raw).every((s) => s.points.length <= TREND_TRAINS));
  assert.ok(qualityDetail(raw, ARRIVED).models.every((m) => m.stage !== 'grill' && m.key));
});

test('two phases: the quick one asks no journal; the heavy one reads what was due, merged over the current record', async () => {
  const { t, calls, fake } = movedWorld({ reviewers: [], cars: [] });
  const quick = await refreshQuick(fake, { ...raw, heavy_at: new Date().toISOString() });
  assert.ok(calls.every((c) => !HEAVY.includes(c.split('#')[0]) && !c.startsWith('ride_check') && !c.startsWith('cost_per_car')), calls.join(' '));
  assert.ok(quick.heavy_due && quick.heavy_due.trains.includes(t.train));
  calls.length = 0;
  const patch = await refreshHeavy(fake, quick);
  assert.ok(calls.includes(`train_figures#${t.train}`));
  const merged = mergeHeavy({ ...quick, calls: { ...quick.calls } }, patch);
  assert.equal(merged.heavy_due, null);
  assert.ok(merged.calls.board.data.trains.some((x) => x.train === t.train));
});

test("lines merged per train: code and tests stacked when the train's cars were read, the total otherwise", () => {
  const s0 = qualityTrends(raw).find((x) => x.key === 'lines_per_train');
  assert.ok(s0 && s0.stacked.length === 2 && s0.points.length > 0);
  const n = s0.points.findLast((x) => !x.running).n;
  const withCars = { ...raw, calls: { ...raw.calls, rail_by_train: { [n]: { ok: true, data: { cars: [{ code_add: 10, tests_add: 5 }, { code_add: 1, tests_add: 0 }] } } } } };
  const p = qualityTrends(withCars).find((x) => x.key === 'lines_per_train').points.find((x) => x.n === n);
  assert.deepEqual([p.v, p.parts.code, p.parts.tests], [16, 11, 5]);
});

test("one car table: the board's figures, railgun's chain, the totals; Dev Time stands in for GO → ready; PR → live only when known", () => {
  const ix = indexOf(raw);
  const b = ix.board.trains.find((x) => ix.trainOf.has(x.train) && x.cars.length > 1);
  const t = ix.trainOf.get(b.train);
  const [c1, c2] = t.cars;
  const cars = [
    { car: c1.car, values: { 'Test runs': 4, 'Passed (%)': 50, 'Cost (USD)': 1.5, 'Dev Time (min)': 30, 'Release Time (min)': 10 }, why: { 'Flaky runs': 'not recorded' } },
    { car: c2.car, values: { 'Test runs': 2, 'Passed (%)': 100, 'Cost (USD)': 0.5 }, why: {} },
  ];
  const board = { ...raw.calls.board, data: { ...raw.calls.board.data, trains: raw.calls.board.data.trains.map((x) => (x.train !== b.train ? x : { ...x, cars })) } };
  const r0 = { ...raw, calls: { ...raw.calls, board, train_quality: {}, rail_by_train: { [t.train]: { ok: true, data: { cars: [{ car_issue: c2.car, go_to_pr_min: 5.2, go_to_ready_min: 20.4, go_to_merged_min: 41, code_add: 7, tests_add: 3 }] } } } } };
  const tb = carTable(r0, t);
  const a = tb.cars.find((c) => c.n === c1.car);
  const z = tb.cars.find((c) => c.n === c2.car);
  assert.deepEqual([a.go_to_ready_min, a.go_to_merged_min, a.go_to_pr_min, a.why.flaky], [30, 40, null, 'not recorded']);
  assert.deepEqual([z.go_to_pr_min, z.go_to_ready_min, z.go_to_merged_min, z.code_add], [5, 20, 41, 7]);
  assert.deepEqual([tb.totals.test_runs, tb.totals.passed_pct, tb.totals.cost, tb.totals.code_add], [6, 67, 2, 7]);
  assert.ok(!tb.columns.some((c) => c.key === 'pr_to_live'));
  assert.ok(['go_to_pr', 'go_to_ready', 'go_to_merged', 'code_add', 'cost', 'test_runs'].every((k) => tb.columns.some((c) => c.key === k)));
});

test('the critical path as it ran: the car merged last, back through the dependency merged last', () => {
  const cars = [{ car: 1, depends: [] }, { car: 2, depends: [1] }, { car: 3, depends: [] }, { car: 4, depends: [2, 3] }, { car: 5, depends: [] }];
  const at = { 1: '10:00', 2: '11:00', 3: '11:30', 4: '13:00', 5: '12:00' };
  const railOf = new Map(Object.entries(at).map(([n, h]) => [Number(n), { merged_at: `2026-11-15T${h}:00Z` }]));
  assert.deepEqual(ranPath(cars, railOf), [3, 4]);
  railOf.set(3, { merged_at: '2026-11-15T10:30:00Z' });
  assert.deepEqual(ranPath(cars, railOf), [1, 2, 4]);
  railOf.set(6, { go_at: '2026-11-15T19:00:00Z', merged_at: '2026-11-15T20:00:00Z' });
  cars.push({ car: 6, depends: [] });
  assert.deepEqual(ranPath(cars, railOf), [1, 2, 4], 'a late lone car is no chain');
  assert.equal(ranPath(cars, new Map()), null);
  const ix = indexOf(raw);
  assert.deepEqual(carTable(raw, ix.trainOf.get(9101)).critical, { kind: 'as it ran', cars: [9121, 9122] }, 'an arrived train draws the path it ran');
});

test('the tails to close come from the depot; each step says where the to-do list has it, or that it has not', () => {
  const depot = { ok: true, data: { trains: [
    { train: 9002, state: 'arrived', version: '0.9.2', short_name: 'B', depot: 'open', manual: { open: [{ step_id: '9002:m1', what: '9002:m1 "copy the release"', kind: 'other' }], done: [], unread: [] }, closeout: { issue: 9010, holds: [] } },
    { train: 9001, state: 'arrived', version: '0.9.1', short_name: 'A', depot: 'open', manual: { open: [{ step_id: '9011:7.1', what: '9011:7.1 "device check"', kind: 'device' }], done: [], unread: [] }, closeout: { issue: 9011, holds: [] } },
    { train: 9000, state: 'arrived', version: '0.9.0', short_name: 'Z', depot: 'done', manual: { open: [], done: [], unread: [] } },
  ] } };
  const todo = { ok: true, data: { body: '## Кандидаты\n- [ ] **Раскатка** копий, шаг `9002:m1`\n- [x] **Старое** без него не закрыть `9011:7.1`\n' } };
  const r = { ...raw, calls: { ...raw.calls, depot }, todo };
  const X = tailsView(r, indexOf(r));
  assert.deepEqual(X.trains.map((t) => t.n), [9001, 9002], 'the arrived trains with an open tail, the oldest first');
  assert.equal(X.trains[1].steps[0].md, 'copy the release');
  assert.deepEqual(X.trains[1].steps[0].todo.map((i) => i.title), ['Раскатка']);
  assert.equal(X.trains[0].steps[0].listed, false, 'a mention in a done item does not list a step');
  assert.deepEqual([X.steps, X.unlisted], [2, 1]);
});

test("an item naming a train's tail lists every open step of that train", () => {
  assert.ok(namesTail('**The tail of #9102** хвост: pay', 9102));
  assert.ok(namesTail('tail of the train #9102 waits', 9102));
  assert.ok(!namesTail('the tail of #91020 waits', 9102), 'another number');
  assert.ok(!namesTail('#9102 shipped\nand later a tail elsewhere', 9102), 'another line');
  const steps = tailsView(raw).trains.find((t) => t.n === ARRIVED).steps;
  assert.ok(steps.length > 0 && steps.every((s) => s.todo.some((i) => i.title === 'The tail of #9102')));
  assert.deepEqual(steps.find((s) => s.id === '9112:7.1').todo.map((i) => i.title), ['Device check again', 'The tail of #9102'], 'by its step id first, then by its tail');
});

test('a planned train is matched by its title or an explicit "train #N", never by a number a note mentions', () => {
  const ix = indexOf(raw);
  const run = ix.trains.find((t) => t.state === 'running') ?? ix.trains[0];
  const mention = planTrain(ix, { title: '3. Something Else «Clean»', md: `**3. Something Else «Clean»** (findings: it waits for what #${run.train} ships)` });
  assert.equal(mention.train, null);
  const titled = planTrain(ix, { title: `0. Tail rt#${run.train}`, md: `**0. Tail rt#${run.train}**` });
  assert.equal(titled.train?.n, run.train);
  const said = planTrain(ix, { title: '9. A plan', md: `**9. A plan** → поезд [rt#${run.train}](x) formed` });
  assert.equal(said.train?.n, run.train);
});

test('a fresh deployment: no snapshot yet, nothing in the journal, no to-do list — every view builds, small', () => {
  const err = (e) => ({ ok: false, error: e, ms: 0 });
  const none = { fetched_at: new Date().toISOString(), mode: 'auto', calls: { status: err('no snapshot yet'), waiting: err('x'), manual_tail: err('x'), depot: err('x'), telemetry: err('x'), board: err('x'), railgun: err('x'), review_yield: err('x'), ride_check: {}, costs_by_train: {}, train_quality: {}, rail_by_train: {}, yield_by_train: {} }, todo: { ...err(NOT_SET), destination: null }, usage: null, server: null };
  const v = allViews(none);
  assert.equal(v.line.running.length + v.line.arrived.length + v.line.next.length, 0);
  assert.equal(v.todo_tasks.ok, false);
  assert.match(v.todo_tasks.error, /no to-do list/, 'the page says no list is set');
  assert.ok(v.quality_trends.every((s) => s.points.length === 0));
  assert.ok(JSON.stringify(v).length < 100000);
  const s = structuredClone(raw);
  const t = s.calls.status.data.status.trains.find((x) => x.state === 'running') ?? s.calls.status.data.status.trains[0];
  s.calls.status.data.status.trains = [{ ...t, train: 1, version: '0.1.0', state: 'running', critical_path: [], closeout: null }];
  Object.assign(s.calls, { board: { ok: true, data: { trains: [] } }, railgun: { ok: true, data: { trains: [], cars: [] } }, review_yield: { ok: true, data: { reviewers: [] } }, ride_check: {}, costs_by_train: {}, train_quality: {}, rail_by_train: {}, yield_by_train: {} });
  s.todo = err(NOT_SET);
  const w = allViews(s);
  assert.equal(w.line.running.length, 1);
  assert.ok(w.details[1].progress.of > 0);
});

test('RT_TODO_LIST: a file in git, a GitHub Discussion or none; unset is no list; anything else is refused, never a default', () => {
  const entry = REGISTRY.find((e) => e.variable === 'RT_TODO_LIST');
  assert.ok(entry && entry.levels.includes('local') && entry.readers.includes('rational-trains/train/ops/server.mjs'));
  const read = (value) => loadSettings({ env: { RT_TODO_LIST: value }, root: null, localDir: null }).get('todoList');
  assert.equal(read('https://github.com/some-org/some.repo/discussions/529'), 'https://github.com/some-org/some.repo/discussions/529');
  assert.equal(read('none'), 'none');
  for (const git of ['git origin rt/todo TODO.md', 'git https://github.com/o/r.wiki.git master Todo.md', 'git git@github.com:o/r.wiki.git master docs/Todo.md']) assert.equal(read(git), git);
  assert.equal(loadSettings({ env: {}, root: null, localDir: null }).get('todoList') ?? null, null, 'unset: no factory list is assumed');
  for (const bad of ['https://github.com/o/r/issues/5', 'http://github.com/o/r/discussions/5', 'https://github.com/o/r/discussions/0', 'https://example.com/o/r/discussions/5', 'https://github.com/o/r/discussions/5?x=1', 'git origin rt/todo TODO.txt', 'git origin ../x TODO.md', 'git origin rt/todo ../TODO.md', 'git https://u:p@github.com/o/r.git rt/todo TODO.md', 'git -o rt/todo TODO.md']) assert.throws(() => read(bad), /RT_TODO_LIST/, bad);
  assert.deepEqual(todoPlace('https://github.com/some-org/some.repo/discussions/529'), { owner: 'some-org', repo: 'some.repo', number: 529, url: 'https://github.com/some-org/some.repo/discussions/529' });
  assert.equal(todoPlace('none'), null);
  assert.equal(todoPlace('git origin rt/todo TODO.md'), null, 'a git list is not read through gh');
  assert.equal(todoPlace(undefined), null);
});

test('the to-do source reads only the place the setting names, and hands back its link', async () => {
  const unset = await readTodo(null);
  assert.deepEqual([unset.ok, unset.error, unset.destination], [false, NOT_SET, null]);
  assert.match((await readTodo('git origin rt/todo TODO.md')).error, /read by train\/todo-list\.mjs/, 'a git list is not read through gh, never said as no list');
  const dir = tmp('ops-gh-');
  try {
    const asked = path.join(dir, 'asked.json');
    const gh = script(dir, 'gh', `require('fs').writeFileSync(${JSON.stringify(asked)}, JSON.stringify(process.argv.slice(2)));\nconsole.log(JSON.stringify({ data: { repository: { discussion: { url: 'https://github.com/o/r/discussions/7', title: 't', body: '## Ждёт X\\n- [ ] **One**', updatedAt: '2026-11-17T00:00:00Z' } } } }));`);
    const r = await readTodo('https://github.com/o/r/discussions/7', { gh });
    assert.equal(r.ok, true, r.error);
    assert.deepEqual([r.destination, r.data.url], ['https://github.com/o/r/discussions/7', 'https://github.com/o/r/discussions/7']);
    const args = JSON.parse(fs.readFileSync(asked, 'utf8'));
    assert.ok(args.includes('owner=o') && args.includes('name=r') && args.includes('number=7'), 'the place as variables, never spliced into the query');
    const failing = script(dir, 'gh-fails', "process.stderr.write('HTTP 404'); process.exit(1);");
    const f = await readTodo('https://github.com/o/r/discussions/7', { gh: failing });
    assert.deepEqual([f.ok, f.destination], [false, 'https://github.com/o/r/discussions/7']);
    assert.match(f.error, /404/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the MCP client: one kept connection, answers as the core expects, restarted when the server exits', async () => {
  assert.equal(STATUS_SERVER, path.join(OPS, '..', 'status', 'mcp-server.mjs'), "the status server beside this copy, never the product's train/");
  const dir = tmp('ops-mcp-');
  const lines = [];
  const server = script(dir, 'fake-mcp.cjs', `const rl = require('readline').createInterface({ input: process.stdin });
const say = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
rl.on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') return say(m.id, { serverInfo: { name: 'fake', version: '9', product: process.argv[3], pid: process.pid } });
  const name = m.params.name;
  if (name === 'exit') process.exit(3);
  if (name === 'boom') return say(m.id, { isError: true, content: [{ type: 'text', text: 'refused' }] });
  if (name === 'text') return say(m.id, { content: [{ type: 'text', text: JSON.stringify({ from: 'text' }) }] });
  say(m.id, { structuredContent: { name, args: m.params.arguments, pid: process.pid } });
});`);
  const client = mcpClient({ product: dir, server, log: (l) => lines.push(l), timeoutMs: 10_000 });
  try {
    const a = await client.call('status');
    assert.equal(a.ok, true, a.error);
    assert.deepEqual(a.data.name, 'status');
    assert.equal(client.serverInfo().product, dir, 'started with --product');
    const b = await client.call('board', { train: 5 });
    assert.deepEqual([b.data.args, b.data.pid], [{ train: 5 }, a.data.pid], 'one process for many calls');
    assert.deepEqual(await client.call('text').then((r) => r.data), { from: 'text' });
    const boom = await client.call('boom');
    assert.deepEqual([boom.ok, boom.error], [false, 'refused']);
    const gone = await client.call('exit');
    assert.deepEqual([gone.ok, gone.error], [false, 'the MCP server exited']);
    const again = await client.call('status');
    assert.ok(again.ok && again.data.pid !== a.data.pid, 'the next call restarts it');
    assert.ok(lines.some((l) => /exited \(3\)/.test(l)));
  } finally {
    client.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** The server's first line names its address; resolves with it, or rejects with what it said instead. */
function started(child) {
  return new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`no address in 20 s: ${out}`)), 20_000);
    child.stdout.on('data', (d) => {
      out += d;
      const m = /Factory Center on (http:\/\/127\.0\.0\.1:\d+\/)/.exec(out);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    child.stderr.on('data', (d) => {
      out += d;
    });
    child.on('exit', (code) => reject(new Error(`exited ${code}: ${out}`)));
  });
}

/** A product holding its own copy of the system, as a plugin's install leaves it, and the snapshot the factory wrote. */
function productWithCopy() {
  const dir = tmp('ops-product-');
  fs.mkdirSync(path.join(dir, '.git'));
  for (const part of ['lib', 'quality', 'train', path.join('cloud-reviewer', 'lib'), 'VERSION', 'settings.defaults.conf']) fs.cpSync(path.join(OPS, '..', '..', part), path.join(dir, 'rational-trains', part), { recursive: true });
  const home = tmp('ops-home-');
  const state = path.join(home, '.rational-trains');
  fs.mkdirSync(state, { recursive: true });
  const status = structuredClone(raw.calls.status.data.status);
  for (const w of Object.values(status.machine.windows)) if (w?.resets_at) w.resets_at = new Date(Date.now() + 3_600_000).toISOString();
  fs.writeFileSync(path.join(state, 'snapshot.json'), JSON.stringify({ schema: 2, at: new Date().toISOString(), by: 'reader', deployment: null, repo: 'example-org/example-product', status }));
  return { dir, home, state };
}

/** #1388: under coverage the copy stays, as v8-lcov.mjs reads the source the server's coverage names. */
async function closeDown(child, { dir, home }) {
  if (child.exitCode === null && child.signalCode === null) {
    const gone = new Promise((resolve) => child.once('exit', resolve));
    child.kill();
    await gone;
  }
  if (!process.env.NODE_V8_COVERAGE) fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
}

test("the server in a product: its own copy's page on 127.0.0.1, the trains from the status MCP, its record in the state folder", async () => {
  const { dir, home, state } = productWithCopy();
  assert.ok(!path.resolve(state).startsWith(path.resolve(os.userInfo().homedir) + path.sep), `#1348: the state folder it removes is a temp one, never under the real home: ${state}`);
  const child = spawn(process.execPath, [path.join(dir, 'rational-trains', 'train', 'ops', 'server.mjs'), '--product', dir, '--port', '0'], { env: { ...process.env, HOME: home, RT_GCP_PROJECT: 'none', RT_TODO_LIST: '', PATH: `${path.join(here, 'fixtures/no-gh')}${path.delimiter}${process.env.PATH}` }, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    const at = await started(child);
    const page = await fetch(at);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /<title>Factory Center<\/title>/);
    assert.equal((await fetch(`${at}core/diff.mjs`)).headers.get('content-type'), 'text/javascript; charset=utf-8');
    assert.equal((await fetch(`${at}server.mjs`)).status, 404, 'only the page and the core it imports');
    let view = null;
    for (let i = 0; i < 150 && !view?.views.line.running.length; i += 1) {
      const r = await fetch(`${at}view.json`);
      view = r.status === 200 ? await r.json() : null;
      if (!view?.views.line.running.length) await new Promise((res) => setTimeout(res, 100));
    }
    assert.deepEqual(view?.views.line.running.map((t) => t.n), [9103], "the running train, from the status MCP's answer");
    assert.equal(view.views.line.meta.version, fs.readFileSync(path.join(dir, 'rational-trains', 'VERSION'), 'utf8').trim(), "the product's copy of the status server answered");
    assert.match(view.views.todo_tasks.error, /no to-do list is set/);
    assert.deepEqual([view.views.usage.ok, view.views.usage.five.left_pct], [true, 70], "the usage windows from the snapshot, through the MCP");
    assert.ok(fs.existsSync(path.join(state, 'ops-center.json')), "its record in the deployment's state folder");
    assert.deepEqual(fs.readdirSync(dir).sort(), ['.git', 'rational-trains'], 'nothing written into the product');
    assert.equal((await fetch(`${at}refresh?mode=todo`, { method: 'POST' })).status, 202);
    assert.equal((await fetch(`${at}train-quality?train=x`, { method: 'POST' })).status, 400);
  } finally {
    await closeDown(child, { dir, home });
  }
});

/** Resolves once `seen()` holds, polled; rejects with `said()` after 30 s. */
async function until(seen, said) {
  for (let i = 0; i < 300; i += 1) {
    if (seen()) return;
    await new Promise((res) => setTimeout(res, 100));
  }
  throw new Error(`not seen in 30 s: ${said()}`);
}

test('with no page open no heavy read and no snapshot rebuild runs; the first page to connect runs the deferred plan', async () => {
  const { dir, home, state } = productWithCopy();
  const snapshot = path.join(state, 'snapshot.json');
  const old = new Date(Date.now() - 10 * 60_000);
  fs.utimesSync(snapshot, old, old);
  const child = spawn(process.execPath, [path.join(dir, 'rational-trains', 'train', 'ops', 'server.mjs'), '--product', dir, '--port', '0'], { env: { ...process.env, HOME: home, RT_GCP_PROJECT: 'none', RT_TODO_LIST: '', PATH: `${path.join(here, 'fixtures/no-gh')}${path.delimiter}${process.env.PATH}` }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  let page = null;
  try {
    const at = await started(child);
    await until(() => /journal read waits for a page/.test(out) && /rebuilt when a page opens/.test(out), () => out);
    assert.doesNotMatch(out, /journal read \(|snapshot\.mjs --now/, 'no journal read and no rebuild while no page is open');
    const now = new Date();
    fs.utimesSync(snapshot, now, now);
    page = await new Promise((resolve, reject) => http.get(`${at}events`, resolve).on('error', reject));
    await until(() => /journal read \([^)]*a page opened\) in \d+ ms; slowest: \S/.test(out), () => out);
    assert.ok(/journal: health (ok|ERR) \d+ ms\n(.*\n)*.*journal: board (ok|ERR) \d+ ms/.test(out) && !/snapshot\.mjs --now/.test(out), `#1408: each call of the first heavy read logged, the first screen first; no rebuild: ${out}`);
  } finally {
    page?.destroy();
    await closeDown(child, { dir, home });
  }
});

test("another copy's server hands a product over to the product's own copy, and refuses a product with none", async () => {
  const exited = (child) => new Promise((resolve) => {
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('exit', (code) => resolve({ code, out }));
  });
  const dir = tmp('ops-handover-');
  try {
    fs.mkdirSync(path.join(dir, '.git'));
    const bare = await exited(spawn(process.execPath, [path.join(OPS, 'server.mjs'), '--product', dir], { stdio: ['ignore', 'pipe', 'pipe'] }));
    assert.equal(bare.code, 2);
    assert.match(bare.out, /holds no copy of Rational Trains with the Factory Center/);
    fs.mkdirSync(path.join(dir, 'rational-trains', 'train', 'ops'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'rational-trains', 'train', 'ops', 'server.mjs'), "console.log('theirs', process.argv.slice(2).join(' ')); process.exit(7);\n");
    const handed = await exited(spawn(process.execPath, [path.join(OPS, 'server.mjs'), '--product', dir, '--port', '9'], { stdio: ['ignore', 'pipe', 'pipe'] }));
    assert.deepEqual([handed.code, handed.out.trim()], [7, `theirs --product ${dir} --port 9`]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the server refuses what it does not take', async () => {
  const child = spawn(process.execPath, [path.join(OPS, 'server.mjs'), '--port', 'many'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let err = '';
  child.stderr.on('data', (d) => {
    err += d;
  });
  const code = await new Promise((resolve) => child.on('exit', resolve));
  assert.equal(code, 2);
  assert.match(err, /--port is a port number/);
});
