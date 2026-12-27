// Imported first: the made-up names and this file's own HOME, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

import { openDatabase } from '../../lib/sqlite.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { validateSnapshot } from '../../lib/status-schema.mjs';
import { CAR_STAGES_CASE, CAR_STAGES_WANT } from '../../quality/check-views/car-stages.mjs';
import { COMPUTE_CASE, COMPUTE_COLUMNS, COMPUTE_WANT } from '../../quality/check-views/costs.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { SIZE_EFFECT_CASE, SIZE_EFFECT_OWN, sizeEffectRow } from '../../quality/check-views/size-effect.mjs';
import { trainInputRow, trainStateRow } from '../../quality/journal.mjs';
import { ensureTables } from '../../quality/sqlite-schema.mjs';
import { insertRows, readyJournal } from '../../quality/sqlite-journal.mjs';
import { ensureViews, twins } from '../../quality/sqlite-views.mjs';
import { build } from '../../train/snapshot.mjs';
import { readBoard } from '../../train/status/board-view.mjs';
import { healthOf, journalReads, journalSql, machineReads, nightlyLimit } from '../../train/status/health-view.mjs';
import { LEGACY, MODERN, SERVER_KEY, TOOLS, UNSUPPORTED_VERSION, VERSION_KEY } from '../../train/status/mcp-server.mjs';
import * as quality from '../../train/status/quality-view.mjs';

const AT = '2026-11-01T10:00:00.000Z';
const ROOT = systemRoot();
const SERVER = path.join(ROOT, 'train', 'status', 'mcp-server.mjs');
const HOME = /** @type {string} */ (process.env.HOME);
const OWNER = REPO.split('/')[0];
const tmp = (/** @type {string} */ name) => fs.mkdtempSync(path.join(os.tmpdir(), `status-834-${name}-`));
const stateOf = (/** @type {string | null} */ deployment) => path.join(HOME, '.rational-trains', ...(deployment ? ['deployments', deployment] : []));

const RIDE_INPUTS = [['subs', '901 902'], ['closeout', '#905'], ['closeout_state', 'open'], ['retrospective', 'no'], ['release', '0.8.9 none']];
const TELEMETRY = { consent: 'on', outbox: '/nowhere', read_at: AT, pending: 1, rejected: 0, export: null, send: { attempted_at: AT, finished_at: AT, by: 'schedule', outcome: 'ok', code: 0, line: '1 taken' }, unrecorded: null, receipts: { taken: 1, newest_day: '2026-11-01' }, scheduled_at: AT, salted: true, cars: [{ train: 900, car: 901, ack: 'taken' }] };

function snapshotOf({ deployment = /** @type {string | null} */ (null), repo = REPO, road = 'Status', api = '2.000', roster = '901 902', closed = /** @type {string[]} */ ([]) } = {}) {
  const trains = [
    { train_issue: 900, state: 'running', state_at: AT, kind: 'standard', short_name: road, version: '0.9.0', arrived_at: null },
    { train_issue: 890, state: 'arrived', state_at: AT, kind: 'standard', short_name: 'Last', version: '0.8.9', arrived_at: AT },
  ];
  const input = (/** @type {number} */ train, /** @type {string} */ name, /** @type {string} */ value) => ({ train_issue: train, input: name, value, said_at: AT });
  const rows = {
    trains,
    cars: [{ pr: 1901, car_issue: 901, train_issue: 900, state: 'MERGED', opened_at: AT }, { pr: 1902, car_issue: 902, train_issue: 900, state: 'OPEN', opened_at: AT }],
    reviews: [],
    tests: [],
    costs: [{ pr: 1901, api_price_usd: api, review_cost_usd: '0.5', test_cost_usd: '0.1', session_cost_usd: '1.4', human_hours: '1' }],
    steps: [{ step_id: '890:m1', train_issue: 890, status: 'open', title: 'Flip the flag', ts: AT }],
    gates: [],
    handbacks: [{ event_id: '1902:handed_back:h', pr: 1902, ts: AT, detail: 'blocked: refused' }, { event_id: '1902:handed_back:h:refused:1', pr: 1902, ts: AT, detail: 'git push --force' }],
    inputs: [input(900, 'roster', roster), ...closed.map((v) => input(900, 'subs_closed', v)), input(900, 'plan:902:depends', '901'), input(900, 'plan:902:title', `${road}: the second car`), input(890, 'manual', 'open'), ...RIDE_INPUTS.map(([name, value]) => input(900, name, value))],
  };
  const state = { by: /** @type {const} */ ('reader'), at: AT, repo, deployment, rowsAt: AT, journalError: null, dispatcher: null, beats: {}, lanes: {}, versions: null, closeoutReviewers: null, inputs: null, inputsAt: null, status: { rows: { ...rows }, error: null }, inbox: { rows: [], at: AT, error: null }, productLabel: null, systemName: 'Example Trains', telemetry: TELEMETRY, previous: null };
  return build({ trains }, state);
}

function product(name, env = '') {
  const dir = tmp(name);
  fs.mkdirSync(path.join(dir, '.git'));
  for (const part of ['lib', 'quality', 'train', path.join('cloud-reviewer', 'lib'), 'VERSION', 'settings.defaults.conf']) fs.cpSync(path.join(ROOT, part), path.join(dir, 'rational-trains', part), { recursive: true });
  if (env) fs.writeFileSync(path.join(dir, 'rational-trains.env'), env);
  return dir;
}

/** @param {string} dir @param {Record<string, any[]>} tables @param {{ views?: boolean }} [o] */
function journalAt(dir, tables, { views = true } = {}) {
  const db = openDatabase(path.join(dir, 'journal.db'));
  if (views) readyJournal(db);
  else ensureTables(db);
  let n = 0;
  for (const [table, rows] of Object.entries(tables)) insertRows(table, rows, { idOf: () => String((n += 1)), db });
  db.close();
}

/** @param {string} dir */
const treeOf = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).map(String).sort().map((f) => { const s = fs.statSync(path.join(dir, f)); return `${f} ${s.size} ${s.mtimeMs}`; }) : null);

/** @param {boolean} [named] */
const envOf = (named = false) => {
  const env = { ...process.env, RT_GCP_PROJECT: 'none' };
  if (named) for (const k of ['RT_GCP_PROJECT', 'RT_REPO_OWNER', 'RT_REPO_NAME']) delete env[k];
  return /** @type {Record<string, string>} */ (env);
};

/** @param {string[]} args @param {any[]} messages @param {{ env?: Record<string, string>, cwd?: string, server?: string }} [o] */
function raw(args, messages, { env = envOf(), cwd = os.tmpdir(), server = SERVER } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [server, ...args], { env, cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, err, replies: out.split('\n').filter(Boolean).map((l) => JSON.parse(l)) }));
    child.stdin.end(messages.map((m) => (typeof m === 'string' ? m : JSON.stringify(m))).join('\n') + '\n');
  });
}

const call = (/** @type {number} */ id, /** @type {string} */ name, args = {}, meta = undefined) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args, ...(meta ? { _meta: meta } : {}) } });
const viewOf = (/** @type {string} */ read) => /`(\w+)`/.exec(read)?.[1] ?? read;
const answerOf = (/** @type {any} */ reply) => reply.result.structuredContent ?? reply.result.content[0].text;

/** @param {string} dir @param {any} [negotiation] */
async function connect(dir, negotiation) {
  const client = new Client({ name: 'status-834-test', version: '1.0.0' }, negotiation ? { versionNegotiation: negotiation } : undefined);
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [SERVER, '--product', dir], env: envOf(), cwd: os.tmpdir(), stderr: 'ignore' }));
  return client;
}

const first = product('first');
fs.mkdirSync(stateOf(null), { recursive: true });
fs.writeFileSync(path.join(stateOf(null), 'snapshot.json'), JSON.stringify(snapshotOf()));
const PARTIAL = { recorded_at: AT, source: 'fixture', reviewer: 'deepseek_agentic', round: 1, train_issue: 9990 };
const at = (/** @type {string} */ hm) => `2026-10-21T${hm}:00Z`;
const rideAt = (/** @type {number} */ minute) => new Date(Date.parse(AT) - (60 - minute) * 60_000).toISOString();
// Train 900's ride: car 901 merged through every rung, 902 still open. Car 9721 waited at the gate before its PR; 9731 has none yet.
const RIDE = {
  trains: ['draft', 'ready', 'running'].map((state, i) => trainStateRow({ train: 900, state, version: '0.9.0', source: 'fixture', recordedAt: rideAt(i) })),
  cars: [{ pr: 1901, recorded_at: rideAt(40), source: 'fixture', car_issue: 901, train_issue: 900, state: 'MERGED', merge_commit: 'c0ffee' }, { pr: 1902, recorded_at: rideAt(40), source: 'fixture', car_issue: 902, train_issue: 900, state: 'OPEN' }],
  car_events: [
    ...[['pr_opened', 10], ['tests_end', 15], ['review_landed', 20], ['round_recorded', 25], ['merged', 40]].map(([stage, m]) => ({ event_id: `1901:${stage}`, recorded_at: rideAt(Number(m)), source: 'fixture', ts: rideAt(Number(m)), stage, pr: 1901 })),
    { event_id: '9721:status_in_progress', recorded_at: at('10:00'), source: 'board', ts: at('10:00'), stage: 'status_in_progress', detail: '#9721' },
    { event_id: '9731:status_in_progress', recorded_at: at('09:00'), source: 'board', ts: at('09:00'), stage: 'status_in_progress', detail: '#9731' },
  ],
  test_runs: [{ run_id: 'ride-1901', recorded_at: rideAt(30), source: 'fixture', verdict: 'PASSED', from_summary: true, pr: 1901 }],
  review_runs: [{ pr: 1901, head: 'c0ffee', reviewer: 'sonnet', recorded_at: rideAt(20), source: 'fixture', round: 1, gate: 'PASS' }],
  gate_runs: [
    { run_id: 'g1', recorded_at: at('10:20'), source: 'gate', train_issue: 9700, car_issue: 9721, verdict: 'WAIT', reason: 'the 5-hour window has 8% left', waited_s: 0 },
    { run_id: 'g2', recorded_at: at('10:25'), source: 'gate', train_issue: 9700, car_issue: 9721, verdict: 'GO', waited_s: 300 },
    { run_id: 'g3', recorded_at: at('08:55'), source: 'gate', train_issue: 9700, car_issue: 9731, verdict: 'GO', waited_s: 0 },
  ],
};
/** @param {Record<string, any[]>[]} cases */
const together = (...cases) => Object.fromEntries([...new Set(cases.flatMap((c) => Object.keys(c)))].map((k) => [k, cases.flatMap((c) => c[k] ?? [])]));
journalAt(stateOf(null), { ...SIZE_EFFECT_CASE, notifications: [false, true, null].map((pushed, i) => ({ notification_id: `n${i >> 1}`, recorded_at: rideAt(i), source: 'dispatch', kind: 'report', severity: 'action', train_issue: 900 + (i >> 1), text: `#90${i >> 1}`, pushed })), review_runs: [...SIZE_EFFECT_CASE.review_runs, { ...PARTIAL, pr: 9991, head: 'x1', gate: 'FAIL (deepseek: empty answer)', kept: 0 }, { ...PARTIAL, pr: 9992, head: 'x2', gate: 'PASS', cost_usd: 0.5, verified_real: 1, verified_false: 1 }] });

// protects: a snapshot fixture the builder would not write, so the tools are tested on a shape no reader meets
test('#834 the fixture snapshot is the builder\'s and holds its schema', () => {
  assert.deepEqual(validateSnapshot(snapshotOf()), []);
});

// protects: a client of either revision that cannot discover, list or call the tools
test('#834 the pinned official client, legacy initialize and 2026-07-28 discovery: every tool listed and answering', { timeout: 90_000 }, async () => {
  const before = treeOf(stateOf(null));
  for (const [negotiation, version] of [[undefined, LEGACY[0]], [{ mode: { pin: MODERN[0] } }, MODERN[0]], [{ mode: 'auto' }, MODERN[0]]]) {
    const client = await connect(first, negotiation);
    try {
      assert.equal(client.getNegotiatedProtocolVersion(), version);
      assert.equal(client.getServerVersion()?.name, 'rational-trains-status');
      const { tools } = await client.listTools();
      assert.deepEqual(tools.map((t) => t.name), TOOLS.map((t) => t.name));
      assert.ok(tools.some((t) => t.name === 'train_figures'), '#1267');
      assert.ok(tools.every((t) => t.annotations?.readOnlyHint === (t.name !== 'say_to_conductor')), '#1941: one tool writes');
      const status = /** @type {any} */ (await client.callTool({ name: 'status', arguments: {} })).structuredContent;
      assert.equal(status.snapshot.at, AT);
      assert.ok(status.snapshot.age_s > 0);
      assert.equal(status.sources.journal.ok, true);
      assert.deepEqual(status.status.trains.map((/** @type {any} */ t) => t.train), [900, 890]);
      assert.deepEqual([status.status.deployment.system_name, status.status.trains[0].cost.usd], ['Example Trains', 2], '#1262: the header\'s name, a train\'s cost inline');
      const train = /** @type {any} */ (await client.callTool({ name: 'train', arguments: { train: 900 } })).structuredContent;
      assert.deepEqual(train.train.critical_path, [902]);
      assert.equal(train.costs.train.usd, 2);
      const car = /** @type {any} */ (await client.callTool({ name: 'car', arguments: { car: 902 } })).structuredContent;
      assert.deepEqual(car.cars.map((/** @type {any} */ c) => [c.train, c.state, c.waiting[0]?.what]), [[900, 'blocked', 'git push --force']]);
      const waiting = /** @type {any} */ (await client.callTool({ name: 'waiting', arguments: { train: 890 } })).structuredContent;
      assert.deepEqual(waiting.waiting.map((/** @type {any} */ w) => [w.kind, w.what, w.step_id, w.title]), [['manual', 'step: 890:m1 "Flip the flag"', '890:m1', 'Flip the flag']]);
      const tail = /** @type {any} */ (await client.callTool({ name: 'manual_tail', arguments: {} })).structuredContent;
      assert.deepEqual(tail.trains.map((/** @type {any} */ t) => [t.train, t.manual.state, t.manual.open[0].what]), [[890, 'open', '890:m1 "Flip the flag"']]);
      const costs = /** @type {any} */ (await client.callTool({ name: 'cost_per_car', arguments: { train: 9800 } })).structuredContent;
      assert.equal(costs.journal.store, 'sqlite');
      assert.deepEqual(costs.cars.map((/** @type {any} */ c) => [c.car, c.prs, c.api_price_usd, c.human_hours]), [[9811, [9812], 6, null], [9821, [9822], 12, null], [9831, [9832, 9833], 19, null]]);
      assert.equal(costs.train.api_price_usd, 37);
      const size = /** @type {any} */ (await client.callTool({ name: 'size_effect', arguments: {} })).structuredContent;
      assert.deepEqual(size.bins.map(sizeEffectRow), SIZE_EFFECT_OWN);
      const yieldOf = /** @type {any} */ (await client.callTool({ name: 'review_yield', arguments: {} })).structuredContent;
      assert.match(yieldOf.journal.read, /v_reviewer_stats/);
      assert.ok(Array.isArray(yieldOf.reviewers));
      const notices = /** @type {any} */ (await client.callTool({ name: 'notifications', arguments: { train: 900, since: '2026-01-01' } })).structuredContent;
      assert.deepEqual([notices.journal.store, viewOf(notices.journal.read), notices.notifications.map((/** @type {any} */ n) => [n.notification_id, n.pushed, n.recorded_at])], ['sqlite', 'notifications_latest', [['n0', true, rideAt(1)]]], "#1273: a notice's newest row");
      assert.match(/** @type {any} */ (await client.callTool({ name: 'notifications', arguments: { since: 'yesterday' } })).content[0].text, /since is a moment in ISO 8601/);
      const wrong = /** @type {any} */ (await client.callTool({ name: 'train', arguments: { train: 1 } }));
      assert.equal(wrong.isError, true);
      assert.match(wrong.content[0].text, /train #1 is not in the snapshot; it names #900, #890/);
    } finally {
      await client.close();
    }
  }
  assert.deepEqual(treeOf(stateOf(null)), before, 'the snapshot and the journal as they were, no -wal or -shm beside it');
});

// protects: review_yield's partial sums read as complete, the reviews they leave out dropped (#908)
test('#908 review_yield keeps a row\'s qualifiers: verdicts_unknown, cost_unknown, cost_failed', async () => {
  const { replies } = await raw(['--product', first], [call(1, 'review_yield', { train: 9990 })]);
  const rows = /** @type {any} */ (answerOf(replies[0])).reviewers;
  assert.deepEqual(rows.map((/** @type {any} */ r) => [r.reviews, r.failed_runs, r.verdicts_unknown, r.cost_unknown, r.cost_failed, r.cost_usd]), [[1, 1, 1, 1, 1, 0.5]]);
});

// protects: the journal's own records served wrong, unnamed, or with a write or a tracker read on the way (#1111)
test('#1111 railgun, ride_check, car_events, telemetry and #1112 board answer from the installed SQLite twins and the snapshot, naming their sources, writing nothing', async () => {
  const rides = product('rides', `RT_DEPLOYMENT=rides\nRT_GCP_PROJECT=none\nRT_REPO_OWNER=${OWNER}\nRT_REPO_NAME=rides\n`);
  const repo = `${OWNER}/rides`;
  fs.mkdirSync(stateOf('rides'), { recursive: true });
  fs.writeFileSync(path.join(stateOf('rides'), 'snapshot.json'), JSON.stringify(snapshotOf({ deployment: 'rides', repo })));
  journalAt(stateOf('rides'), Object.fromEntries(Object.entries(together(SIZE_EFFECT_CASE, CAR_STAGES_CASE, RIDE)).map(([t, rows]) => [t, rows.map((r) => ({ ...r, repo }))])));
  const before = treeOf(stateOf('rides'));
  const { replies } = await raw(['--product', rides], [
    call(1, 'railgun', { train: 9800 }),
    call(2, 'railgun', { weeks: 3 }),
    call(3, 'ride_check', { train: 900 }),
    call(4, 'ride_check', { train: 9700 }),
    call(5, 'car_events', { car: 9721 }),
    call(6, 'car_events', { car: 9731, train: 9700 }),
    call(7, 'car_events', { car: 9711 }),
    call(8, 'telemetry'),
    call(9, 'railgun', { weeks: 0 }),
    call(10, 'board', { train: 900 }),
    call(11, 'railgun', { trains: [9800, 9850] }),
    call(12, 'railgun', { train: 9850 }),
    call(13, 'railgun', { train: 9800, trains: [9850] }),
    call(14, 'railgun', { trains: [9800, 9800] }),
  ], { env: envOf(true) });
  const [speed, weeks, ride, unread, gated, early, stages, telemetry, wrong, board, both, other, mixed, twice] = replies.sort((a, b) => a.id - b.id).map(answerOf);
  const cars = (/** @type {any} */ r) => r.cars.map((/** @type {any} */ c) => [c.train_issue, c.car_issue]);
  assert.deepEqual(both.journal.read.map(viewOf), ['v_railgun_trains', 'v_railgun'], '#1267: two trains, one read');
  assert.deepEqual([both.trains.map((/** @type {any} */ t) => t.train_issue).sort(), cars(both)], [[...speed.trains, ...other.trains].map((t) => t.train_issue).sort(), [...cars(speed), ...cars(other)]]);
  assert.ok(cars(other).length > 0);
  assert.match(mixed, /train or trains, not both/);
  assert.match(twice, /trains is a list of 1 to 50 different issue numbers/);
  assert.deepEqual([speed.journal.store, speed.journal.read.map(viewOf)], ['sqlite', ['v_railgun_trains', 'v_railgun']]);
  assert.deepEqual([speed.trains.map((/** @type {any} */ t) => t.train_issue), speed.cars.map((/** @type {any} */ c) => c.car_issue), speed.weeks], [[9800], [9811, 9821, 9831], null]);
  assert.ok(speed.cars.every((/** @type {any} */ c) => c.merged_at === null || /^\d{4}-\d{2}-\d{2}T/.test(c.merged_at)), 'moments as ISO times');
  assert.deepEqual([weeks.cars, weeks.weeks.length <= 3, weeks.weeks.length > 0], [null, true, true]);
  assert.match(weeks.journal.read.at(-1), /v_railgun_weeks/);

  const rungs = (/** @type {any} */ r) => r.rungs.map((/** @type {any} */ l) => `${l.mark} ${l.rung}: ${l.text}`);
  assert.equal(ride.snapshot.at, AT);
  assert.deepEqual(ride.journal.read.map(viewOf), ['trains', 'cars_latest', 'car_events_latest', 'test_runs_cars', 'review_runs_latest']);
  for (const line of ['⏳ states: draft → ready → running, waiting for arrived', '✅ cars: #901: PR #1901 merged', '✅ ride: #901: pr_opened, tests_end, review_landed, round_recorded, merged', '✅ tests: #901: a run PASSED', "✅ reviews: #901: sonnet's gate PASS, round 1", '⏳ cars: #902: PR #1902 is open, waiting for its merge', '⏳ close-out: #905 still open', '⏳ retrospective: no comment on #900 opens with ## Retrospective yet', '✅ telemetry: #901: acknowledged by the receiver (202, or 409: taken before)']) assert.ok(rungs(ride).includes(line), `${line}\n${rungs(ride).join('\n')}`);
  assert.ok(!rungs(ride).some((/** @type {string} */ l) => l.startsWith('❔')), 'every fact read');
  assert.equal(ride.verdict, rungs(ride).some((/** @type {string} */ l) => l.startsWith('❌')) ? 'failed' : 'waiting');
  assert.deepEqual(unread.rungs.filter((/** @type {any} */ l) => l.mark === '❔').map((/** @type {any} */ l) => l.rung), ['cars', 'release', 'close-out', 'retrospective']);
  assert.match(rungs(unread).join('\n'), /❔ release: not read: #9700 is not in the snapshot/);
  assert.match(rungs(unread).join('\n'), /⏳ cars: #9721: PR #9722 is open, waiting for its merge/, 'the journal is still read: its cars stand in for the sub-issues');

  assert.deepEqual(gated.prs.map((/** @type {any} */ p) => p.pr), [9722]);
  assert.deepEqual(gated.timeline.map((/** @type {any} */ e) => [e.at.slice(11, 16), e.stage, e.verdict ?? e.pr ?? e.detail]), [['10:00', 'status_in_progress', '#9721'], ['10:20', 'gate', 'WAIT'], ['10:25', 'gate', 'GO']]);
  assert.equal(gated.timeline[1].reason, 'the 5-hour window has 8% left');
  assert.deepEqual(gated.stages.map((/** @type {any} */ s) => [s.pr, s.stage, s.minutes]), [[9722, 'tests', 5]]);
  assert.deepEqual([early.prs, early.timeline.map((/** @type {any} */ e) => [e.stage, e.verdict ?? e.detail])], [[], [['gate', 'GO'], ['status_in_progress', '#9731']]], 'a car with no PR yet: its GO and its gate');
  assert.deepEqual(stages.stages.map((/** @type {any} */ s) => [s.stage, s.minutes]), CAR_STAGES_WANT.filter((w) => w[0] === 9711).map((w) => [w[2], w[3]]));
  assert.ok(stages.timeline.some((/** @type {any} */ e) => e.stage === 'handed_back'));
  assert.deepEqual(gated.journal.read.map(viewOf), ['cars_latest', 'car_events_latest', 'gate_runs_latest', 'v_car_stages']);

  assert.deepEqual([telemetry.snapshot.at, telemetry.telemetry.send.outcome, telemetry.telemetry.cars], [AT, 'ok', [{ train: 900, car: 901, ack: 'taken' }]]);
  // protects: an answer that passes a snapshot naming no writer, a release before #1414's, off as the server's own
  assert.deepEqual(telemetry.snapshot.writer, { by: 'reader', version: null, sha: null, older: true, reader: fs.readFileSync(path.join(systemRoot(), 'VERSION'), 'utf8').trim() });
  assert.match(wrong, /weeks is a whole number from 1 to 520/);
  assert.deepEqual(board.journal.read.map(viewOf), ['trains_latest', 'v_trains', 'trains', 'cars_latest', 'train_inputs', 'cars_latest', 'review_runs_latest', 'test_runs_cars', 'car_events_latest', 'car_costs_latest'], '#1112, #1149: every PR of its cars');
  assert.deepEqual(board.trains.map((/** @type {any} */ t) => [t.train, t.live, t.cars.map((/** @type {any} */ c) => [c.car, c.state, c.values.Status, c.values.Rounds, c.values['Test runs']])]), [[900, 'snapshot', [[901, 'merged', 'Todo', 1, 1], [902, 'blocked', 'Todo', null, 0]]]]);
  assert.deepEqual(treeOf(stateOf('rides')), before, 'the journal and the snapshot as they were');
});

// protects: a car closed by hand with no PR read planned or working on the board, unlike the snapshot (#1372, C1)
test('#1372 board: a car closed by hand with no PR reads closed, the snapshot\'s state', async () => {
  const snap = snapshotOf({ roster: '901 902 903', closed: ['903'] });
  const rows = { trains: RIDE.trains, cars: RIDE.cars, train_inputs: [trainInputRow({ train: 900, input: 'roster', value: '901 902 903', saidAt: AT })] };
  const fx = fixtureJournal({ rows: Object.fromEntries(Object.entries(rows).map(([t, list]) => [t, list.map((r) => ({ ...r, repo: REPO }))])) });
  const board = await readBoard({ askAll: async (reads) => ({ journal: { read: reads.map(([view]) => view) }, rows: reads.map(([, sql]) => fx.query(sql)) }), train: 900, status: snap.status, why: null });
  fx.close();
  const road = snap.status.trains.find((/** @type {any} */ t) => t.train === 900);
  assert.equal(road.cars.find((/** @type {any} */ c) => c.car === 903).state, 'closed');
  assert.deepEqual(board.trains[0].cars.map((/** @type {any} */ c) => [c.car, c.state]), road.cars.map((/** @type {any} */ c) => [c.car, c.state]));
});

// protects: a train's figures that need six calls, a part's failure that sinks the others, or a car's unknown fact read as 0 (#1267)
test('#1267 train_figures: every part in one answer, each car\'s size, developer and reviewers, the close-out by its scope, a failed part its own why', async () => {
  const figures = product('figures', `RT_DEPLOYMENT=figures\nRT_GCP_PROJECT=none\nRT_REPO_OWNER=${OWNER}\nRT_REPO_NAME=figures\n`);
  const repo = `${OWNER}/figures`;
  const t = (/** @type {string} */ hm) => `2026-11-15T${hm}:00Z`;
  const pr = (/** @type {number} */ n, /** @type {number} */ car, /** @type {string} */ hm, /** @type {Record<string, any>} */ o = {}) => ({ pr: n, recorded_at: t(hm), source: 'fixture', car_issue: car, train_issue: 9600, state: 'MERGED', branch: `feat/${car}-car`, opened_at: t('08:00'), merged_at: t(hm), ...o });
  const set = { set_developer_model: 'claude-opus-5-5', set_developer_effort: 'high' };
  const review = (/** @type {number} */ n, /** @type {string} */ reviewer, /** @type {number | null} */ round, /** @type {Record<string, any>} */ o) => ({ pr: n, head: `h${n}`, reviewer, round, recorded_at: t('11:00'), source: 'fixture', train_issue: 9600, ...o });
  journalAt(stateOf('figures'), Object.fromEntries(Object.entries({
    trains: [trainStateRow({ train: 9600, state: 'arrived', version: '0.9.6', source: 'fixture', recordedAt: t('07:00') })],
    cars: [
      pr(9612, 9611, '10:00', { state: 'OPEN', merged_at: null, developer_model: 'claude-opus-5-5', developer_effort: 'xhigh', developer_effort_turns: 'xhigh 40', set_max_code_lines: 250, ...set }),
      pr(9612, 9611, '12:00', set),
      pr(9622, 9621, '12:00'),
      pr(9632, 9631, '12:00', { state: 'OPEN', merged_at: null }),
      pr(9601, 9600, '13:00', { branch: 'train/0.9.6' }),
    ],
    car_diffs: [{ pr: 9612, head: 'h9612', path: 'src/a.js', status: 'added', additions: 40, deletions: 0, comment_additions: 0, comment_deletions: 0, blank_additions: 0, blank_deletions: 0, type_comment_additions: 0, moved_additions: 0, moved_deletions: 0, recorded_at: t('12:00'), source: 'fixture' }],
    car_commits: [{ pr: 9612, head: 'h9612', sha: 'c9612', path: null, recorded_at: t('12:00'), source: 'fixture' }],
    review_runs: [
      review(9612, 'sonnet', 1, { seconds: 120, changed_read: 1, changed_files: 2, kept: 2, verified_real: 1, model: 'claude-sonnet-5-5' }),
      review(9612, 'sonnet', 2, { head: 'h9612b', seconds: 60, changed_read: 2, changed_files: 2, kept: 0, verified_real: 0, model: 'claude-sonnet-5-5' }),
      review(9612, 'deepseek_agentic', 1, { seconds: null, changed_read: null, changed_files: 2, kept: 0, gate: 'FAIL (API 402)' }),
      review(9601, 'claude', null, { seconds: 900, changed_read: 30, changed_files: 40, kept: 3, verified_real: 2, train_run_at: t('14:00') }),
    ],
  }).map(([table, rows]) => [table, rows.map((r) => ({ ...r, repo }))])));
  const old = product('figures-old', `RT_DEPLOYMENT=figuresold\nRT_GCP_PROJECT=none\nRT_REPO_OWNER=${OWNER}\nRT_REPO_NAME=figuresold\n`);
  journalAt(stateOf('figuresold'), { cars: [{ pr: 1, recorded_at: AT, source: 't', car_issue: 2, train_issue: 3, state: 'MERGED' }] }, { views: false });
  const before = treeOf(stateOf('figures'));
  const [{ replies }, { replies: olds }] = [await raw(['--product', figures], [call(1, 'train_figures', { train: 9600 })], { env: envOf(true) }), await raw(['--product', old], [call(1, 'train_figures', { train: 3 })], { env: envOf(true) })];
  const got = answerOf(replies[0]);
  const PARTS = ['board', 'ride_check', 'cost_per_car', 'review_yield', 'railgun', 'car_facts'];
  assert.deepEqual([got.train, got.snapshot, PARTS.filter((p) => got[p]?.why)], [9600, null, []], JSON.stringify(PARTS.map((p) => got[p]?.why)));
  assert.deepEqual(got.board.trains.map((/** @type {any} */ b) => b.train), [9600]);
  assert.deepEqual(got.cost_per_car.cars.map((/** @type {any} */ c) => c.car), [9611, 9621, 9631]);
  assert.equal(got.car_facts.journal.store, 'sqlite');
  assert.deepEqual(got.car_facts.journal.read.map(viewOf), ['cars_latest', 'v_pr_size', 'review_runs_facts', 'turn_usage_latest']);
  const [a, b, c] = got.car_facts.cars;
  assert.deepEqual(got.car_facts.cars.map((/** @type {any} */ x) => [x.car, x.prs]), [[9611, [9612]], [9621, [9622]], [9631, [9632]]], 'the release PR is no car');
  assert.deepEqual(a.size, { bare_code_lines: 40, bare_partial: false, large: false, max_code_lines: 250 });
  assert.deepEqual(a.developer, { model: 'claude-opus-5-5', effort: 'xhigh', effort_from: 'transcript', executor: 'claude', turns: [], effort_turns: 'xhigh 40', set_model: 'claude-opus-5-5', set_effort: 'high' });
  assert.deepEqual(a.reviewers.map((/** @type {any} */ r) => [r.reviewer, r.scope, r.runs, r.rounds, r.seconds, r.changed_read, r.changed_files, r.kept, r.unique_real]), [['deepseek_agentic', 'car', 1, [1], null, null, 2, 0, null], ['sonnet', 'car', 2, [1, 2], 180, 3, 4, 2, 0]], 'an unknown fact stays null');
  assert.deepEqual([b.size, b.developer.model, b.reviewers], [{ bare_code_lines: null, bare_partial: null, large: null, max_code_lines: null }, null, []], 'its diff not recorded: unknown, never 0');
  assert.deepEqual([c.size, c.why.size], [null, 'no merged PR of it is in v_pr_size: the view measures merged PRs alone']);
  assert.deepEqual(got.car_facts.train_reviewers.map((/** @type {any} */ r) => [r.reviewer, r.scope, r.rounds, r.seconds, r.changed_read, r.unique_real]), [['claude close-out', 'close-out', [null], 900, 30, 0]]);
  assert.deepEqual(treeOf(stateOf('figures')), before, 'nothing written');

  const unread = answerOf(olds[0]);
  assert.equal(olds[0].result.isError, undefined, 'the call answers though each part failed');
  for (const part of PARTS) assert.match(String(unread[part]?.why), /predates its/, part);
});

// protects: a journal from before the twins upgraded by a read, or its missing view not named (#1111)
test('#1111 a journal from before v_car_stages and v_railgun_weeks stays as it is, and the tool names the view it lacks', async () => {
  const product1111 = product('pre-1111', `RT_DEPLOYMENT=pre1111\nRT_GCP_PROJECT=none\nRT_REPO_OWNER=${OWNER}\nRT_REPO_NAME=pre1111\n`);
  const dir = stateOf('pre1111');
  fs.mkdirSync(dir, { recursive: true });
  const db = openDatabase(path.join(dir, 'journal.db'));
  ensureTables(db);
  ensureViews(db, { all: twins().filter((t) => !['v_car_stages', 'v_railgun_weeks'].includes(t.name)) });
  db.close();
  const before = treeOf(dir);
  const { replies } = await raw(['--product', product1111], [call(1, 'railgun', { weeks: 2 }), call(2, 'car_events', { car: 1 }), call(3, 'railgun', { train: 1 })], { env: envOf(true) });
  const [weeks, stages, train] = replies.sort((a, b) => a.id - b.id);
  assert.deepEqual([weeks.result.isError, stages.result.isError], [true, true]);
  assert.match(answerOf(weeks), /predates its table v_railgun_weeks/);
  assert.match(answerOf(stages), /predates its table v_car_stages/);
  assert.deepEqual(answerOf(train).trains, [], 'a train with no row reads empty, never an error');
  assert.deepEqual(treeOf(dir), before, 'nothing made or changed');
});

const QUALITY_FINDINGS = {
  cars: [{ pr: 9501, recorded_at: AT, source: 'fixture', car_issue: 9511, train_issue: 9500, state: 'MERGED', branch: 'feat/9511-a' }, { pr: 9509, recorded_at: AT, source: 'fixture', car_issue: 9500, train_issue: null, state: 'MERGED', branch: 'train/0.9.5' }, { pr: 9401, recorded_at: AT, source: 'fixture', car_issue: 9411, train_issue: 9400, state: 'MERGED', branch: 'feat/9411-b' }],
  findings: [
    { pr: 9501, head: 'h1', finding_id: 'S1', recorded_at: AT, source: 'car-report', round: 1, reviewer: 'sonnet', kind: 'kept', severity: 'P2', place: 'a.js:3', verdict: 'pending', overlap_ids: ['A1'] },
    { pr: 9501, head: 'h1', finding_id: 'S1', recorded_at: '2026-11-01T11:00:00.000Z', source: 'car-report', round: 1, reviewer: 'sonnet', kind: 'kept', severity: 'P2', place: 'a.js:3', verdict: 'real', overlap_ids: ['A1'] },
    { pr: 9501, head: 'h1', finding_id: 'A1', recorded_at: AT, source: 'car-report', round: 1, reviewer: 'deepseek_agentic', kind: 'kept', severity: 'P3', place: 'a.js:4', verdict: 'false', overlap_ids: [] },
    { pr: 9509, head: 'm1', finding_id: 'C1', recorded_at: AT, source: 'codex-train', reviewer: 'codex', kind: 'kept', severity: 'P1', verdict: 'real', overlap_ids: [], train_issue: 9500, train_run_at: AT },
    { pr: 9401, head: 'h9', finding_id: 'S1', recorded_at: AT, source: 'car-report', round: 1, reviewer: 'sonnet', kind: 'kept', severity: 'P3', verdict: 'real', overlap_ids: [] },
  ],
};
const withRepo = (/** @type {Record<string, any[]>} */ tables, /** @type {string} */ repo) => Object.fromEntries(Object.entries(tables).map(([t, rows]) => [t, rows.map((r) => ({ ...r, repo }))]));

// protects: a quality view served only through its own SQL, a car's finding left without its train, or a store's shape (a [{ v }] list, 'true', epoch seconds) passed on raw (#1268)
test('#1268 scorecard, findings and compute_costs read the views as the fixtures want them, on the SQLite twins and from BigQuery\'s REST shape alike', async () => {
  const fx = fixtureJournal({ rows: withRepo(QUALITY_FINDINGS, REPO), asRows: withRepo({ test_runs_cars: COMPUTE_CASE.runs, v_cars: COMPUTE_CASE.cars, v_trains: COMPUTE_CASE.trains }, REPO) });
  const ask = async (/** @type {string} */ view, /** @type {string} */ sql) => ({ journal: { read: view }, rows: fx.query(sql) });
  const costs = await quality.computeCosts(ask, { train: null, grain: null });
  const key = (/** @type {any[]} */ r) => JSON.stringify(r.slice(0, 6));
  assert.deepEqual(costs.rows.map((r) => COMPUTE_COLUMNS.map((k) => (typeof r[k] === 'number' ? Math.round(r[k] * 1e4) / 1e4 : r[k]))).map(key).sort(), COMPUTE_WANT.map(key).sort());
  const car = costs.rows.find((r) => r.car_pr === 9901);
  assert.deepEqual([car?.runs, car?.failed_runs, car?.queue_cost_usd, car?.first_run_at], [3, 1, 0.3, '2026-10-20T10:00:00.000Z']);
  assert.deepEqual((await quality.computeCosts(ask, { train: 9900, grain: 'train' })).rows.map((r) => [r.grain, r.train_issue, r.train_version, r.runs]), [['train', 9900, '0.9.0', 6]]);

  const found = await quality.findings(ask, { train: 9500 });
  assert.deepEqual(found.rows.map((f) => [f.train_issue, f.car_issue, f.pr, f.finding_id, f.reviewer, f.round, f.severity, f.verdict, f.overlap_ids]), [[9500, 9511, 9501, 'A1', 'deepseek_agentic', 1, 'P3', 'false', []], [9500, 9511, 9501, 'S1', 'sonnet', 1, 'P2', 'real', ['A1']], [9500, null, 9509, 'C1', 'codex', null, 'P1', 'real', []]], 'the newest verdict; the close-out\'s finding is no car\'s');
  assert.equal(found.rows[2].train_run_at, AT);

  const scored = fixtureJournal({ asRows: withRepo({ v_train_scorecard: [{ train_issue: 9500, started_at: AT, released: true, coverage_lines_pct: 81.5, coverage_lines_pct_worse: false, eslint_findings: null, eslint_findings_worse: true }] }, REPO) });
  const card = await quality.scorecard(async (view, sql) => ({ journal: { read: view }, rows: scored.query(sql) }), { train: 9500 });
  assert.deepEqual(card.rows.map((r) => [r.train_issue, r.started_at, r.released, r.coverage_lines_pct, r.coverage_lines_pct_worse, r.eslint_findings, r.eslint_findings_worse]), [[9500, AT, true, 81.5, false, null, true]]);
  const twin = fixtureJournal();
  assert.deepEqual((await quality.scorecard(async (view, sql) => ({ journal: { read: view }, rows: twin.query(sql) }), { train: null })).rows, [], 'every chosen column is the twin\'s');

  /** @type {string[]} */
  const sent = [];
  const rest = async (/** @type {string} */ view, /** @type {string} */ sql) => (sent.push(sql), { journal: { read: view }, rows: [{ train_issue: '9500', started_at: '1.7619912E9', released: 'false', overlap_ids: [{ v: 'A1' }], cost_usd: '0.75', train_version: '0.9.0', severity: 'P2' }] });
  for (const read of [quality.scorecard, quality.findings, quality.computeCosts]) assert.deepEqual((await read(rest, { train: 9500 })).rows[0], { train_issue: 9500, started_at: '2025-11-01T10:00:00.000Z', released: read === quality.scorecard ? false : 'false', overlap_ids: ['A1'], cost_usd: 0.75, train_version: '0.9.0', severity: 'P2' });
  for (const [sql, view] of sent.map((s, i) => [s, ['v_train_scorecard', 'findings_latest', 'v_compute_costs'][i]])) {
    const text = [path.join('views', `${view}.sql`), path.join('schema', 'findings.json'), path.join('schema', 'cars.json')].map((f) => fs.readFileSync(path.join(ROOT, 'quality', f), 'utf8')).join('\n');
    assert.match(sql, new RegExp(`\`\\{\\{project\\}\\}\\.\\{\\{dataset\\}\\}\\.${view}\``));
    for (const column of /^SELECT (.*?) FROM/.exec(sql)?.[1].split(', ') ?? []) assert.ok(new RegExp(`\\b${column}\\b`).test(text), `${view}: BigQuery's view has ${column}`);
  }
});

// protects: a quality tool unreachable over the server, a bad grain answered, or an older journal's missing view not named (#1268)
test('#1268 the quality tools over the server: findings from the installed journal, a wrong grain refused, an older journal naming the view it lacks', async () => {
  const live = product('quality', `RT_DEPLOYMENT=quality\nRT_GCP_PROJECT=none\nRT_REPO_OWNER=${OWNER}\nRT_REPO_NAME=quality\n`);
  journalAt(stateOf('quality'), withRepo(QUALITY_FINDINGS, `${OWNER}/quality`));
  const old = product('quality-old', `RT_DEPLOYMENT=qualityold\nRT_GCP_PROJECT=none\nRT_REPO_OWNER=${OWNER}\nRT_REPO_NAME=qualityold\n`);
  const db = openDatabase(path.join(stateOf('qualityold'), 'journal.db'));
  ensureTables(db);
  ensureViews(db, { all: twins().filter((t) => !['v_train_scorecard', 'v_compute_costs'].includes(t.name)) });
  db.close();
  const before = treeOf(stateOf('qualityold'));
  const [{ replies }, { replies: olds }] = [await raw(['--product', live], [call(1, 'findings', { train: 9400 }), call(2, 'compute_costs', { grain: 'week' }), call(3, 'findings', {}), call(4, 'compute_costs', { grain: 'car' })], { env: envOf(true) }), await raw(['--product', old], [call(1, 'scorecard'), call(2, 'compute_costs', { train: 1 })], { env: envOf(true) })];
  const [found, grain, none, cars] = replies.sort((a, b) => a.id - b.id).map(answerOf);
  assert.deepEqual([found.journal.store, viewOf(found.journal.read), found.findings.map((/** @type {any} */ f) => [f.car_issue, f.finding_id])], ['sqlite', 'findings_latest', [[9411, 'S1']]]);
  assert.match(grain, /grain is train or car, not "week"/);
  assert.match(none, /train is an issue number/);
  assert.deepEqual([cars.grain, cars.rows], ['car', []]);
  const [card, costs] = olds.sort((a, b) => a.id - b.id);
  assert.deepEqual([card.result.isError, costs.result.isError], [true, true]);
  assert.match(answerOf(card), /predates its table v_train_scorecard/);
  assert.match(answerOf(costs), /predates its table v_compute_costs/);
  assert.deepEqual(treeOf(stateOf('qualityold')), before, 'nothing made or changed');
});

const NOW = Date.now();
const ago = (/** @type {number} */ h) => new Date(NOW - h * 3600e3).toISOString();
const testRun = (/** @type {string} */ run_id, /** @type {number} */ h, more = {}) => ({ run_id, recorded_at: ago(h), source: 'fixture', started_at: ago(h), verdict: 'PASSED', from_summary: false, branch: 'main', commit: 'c1', vitest_seconds: 100, wall_seconds: 200, tests_total: 10, cost_usd: 0.5, ...more });
const testFile = (/** @type {'r1' | 'r5'} */ run_id, /** @type {string} */ p, /** @type {string} */ status, /** @type {number} */ seconds) => ({ run_id, path: p, recorded_at: ago({ r1: 6, r5: 5 }[run_id]), source: 'fixture', started_at: ago({ r1: 6, r5: 5 }[run_id]), commit: 'c1', status, seconds, tests: 3 });
const finding = (/** @type {string} */ run_id, /** @type {string} */ branch, /** @type {number} */ h, more = {}) => ({ run_id, tool: 'eslint', kind: 'tool', rule: '(tool)', recorded_at: ago(h), source: 'build', started_at: ago(h), commit: `c-${run_id}`, branch, mode: 'enforce', status: 'ok', ...more });
const QUALITY_TESTS = {
  test_runs: [testRun('r1', 6), testRun('r5', 5, { verdict: 'FAILED', tests_failed: 1 }), testRun('r4', 4, { dirty: true }), testRun('r3', 3, { coverage_build: true, coverage_lines_pct: 80, label: 'nightly' })],
  test_files: [testFile('r1', 'a.test.mjs', 'passed', 2), testFile('r5', 'a.test.mjs', 'failed', 4), testFile('r1', 'b.test.mjs', 'passed', 9)],
  coverage_dirs: [{ run_id: 'r3', dir: 'lib', recorded_at: ago(3), source: 'fixture', started_at: ago(3), files: 4, lines_pct: 70 }],
  static_findings: [finding('s-old', 'main', 30), finding('s-new', 'main', 20), finding('s-new', 'main', 20, { kind: 'rule', rule: 'no-unused-vars', count: 3, baseline: 2, held: false, failed: true }), finding('s-feat', 'feat/x', 10, { tool: 'knip' })],
};

// protects: a quality view of the Telemetry tab's "not through the MCP yet" read through its own SQL, a DATE() the SQLite reader refuses, the newest static run taken from another branch, or a store's shape passed on raw (#1269)
test('#1269 tests_trend, coverage, flaky_files, slowest_files and static_analysers read the views on the SQLite twins and from BigQuery\'s REST shape alike', async () => {
  const fx = fixtureJournal({ rows: withRepo(QUALITY_TESTS, REPO) });
  const ask = async (/** @type {string} */ view, /** @type {string} */ sql) => ({ journal: { read: view }, rows: fx.query(sql) });
  const days = (await quality.testsTrend(ask, {})).rows;
  assert.deepEqual([days.reduce((n, d) => n + d.runs, 0), days.reduce((n, d) => n + d.passed, 0), days.map((d) => d.day)], [2, 1, days.map((d) => d.day).sort().reverse()], 'full, committed, non-coverage runs, newest day first');
  assert.equal((await quality.testsTrend(ask, { days: 1 })).rows.length, 1);
  assert.deepEqual((await quality.coverage(ask, {})).rows.map((r) => [r.run_id, r.dir, r.lines_pct, r.label, r.started_at]), [['r3', '(all)', 80, 'nightly', ago(3)]]);
  assert.deepEqual((await quality.coverage(ask, { dir: 'lib' })).rows.map((r) => [r.run_id, r.dir, r.files, r.lines_pct, r.branch]), [['r3', 'lib', 4, 70, 'main']]);
  assert.deepEqual((await quality.flakyFiles(ask, {})).rows.map((r) => [r.path, r.flaky_commits, r.failed_runs, r.passed_runs, r.first_seen, r.last_seen]), [['a.test.mjs', 1, 1, 1, ago(6), ago(5)]]);
  assert.deepEqual((await quality.slowestFiles(ask, {})).rows.map((r) => [r.path, r.runs, r.max_seconds, r.last_seen]), [['b.test.mjs', 1, 9, ago(6)], ['a.test.mjs', 2, 4, ago(5)]]);
  assert.deepEqual((await quality.slowestFiles(ask, { top: 1 })).rows.map((r) => r.path), ['b.test.mjs']);
  const main = (await quality.staticAnalysers(ask, { branch: 'main' })).rows;
  assert.deepEqual(main.map((r) => [r.run_id, r.commit, r.tool, r.kind, r.rule, r.count, r.baseline, r.held, r.failed, r.started_at]), [['s-new', 'c-s-new', 'eslint', 'rule', 'no-unused-vars', 3, 2, false, true, ago(20)], ['s-new', 'c-s-new', 'eslint', 'tool', '(tool)', null, null, null, null, ago(20)]], "the newest run of the branch, not a newer one elsewhere");
  assert.deepEqual((await quality.staticAnalysers(ask, { branch: 'feat/x' })).rows.map((r) => [r.run_id, r.tool]), [['s-feat', 'knip']]);
  await assert.rejects(quality.staticAnalysers(ask, { branch: "x' OR '1" }), /not a plain name/);

  /** @type {string[]} */
  const sent = [];
  const rest = async (/** @type {string} */ view, /** @type {string} */ sql) => (sent.push(sql), { journal: { read: view }, rows: [{ day: '2026-11-01', pass_rate: '0.5', last_seen: '1.7619912E9', held: 'true', count: '3', dir: '(all)' }] });
  const reads = /** @type {const} */ ([[quality.testsTrend, 'v_tests_trend'], [quality.coverage, 'v_coverage_trend'], [quality.flakyFiles, 'v_flaky_files'], [quality.slowestFiles, 'v_slowest_files'], [quality.staticAnalysers, 'static_findings_latest']]);
  for (const [read, view] of reads) {
    const row = (await read(rest, {})).rows[0];
    assert.deepEqual(row, { day: '2026-11-01', pass_rate: 0.5, last_seen: '2025-11-01T10:00:00.000Z', held: view === 'static_findings_latest' ? true : 'true', count: 3, dir: '(all)' }, view);
  }
  for (const [i, sql] of sent.entries()) {
    const view = reads[i][1];
    assert.match(sql, new RegExp(`FROM \`\\{\\{project\\}\\}\\.\\{\\{dataset\\}\\}\\.${view}\``));
    assert.doesNotMatch(sql, /\bDATE\s*\(/, `${view}: its day is a DATE already`);
    const text = view === 'static_findings_latest' ? fs.readFileSync(path.join(ROOT, 'quality', 'schema', 'static_findings.json'), 'utf8') : fs.readFileSync(path.join(ROOT, 'quality', 'views', `${view}.sql`), 'utf8');
    for (const column of /^SELECT (.*?) FROM/.exec(sql)?.[1].split(', ') ?? []) assert.ok(new RegExp(`\\b${column.replaceAll('`', '')}\\b`).test(text), `${view}: BigQuery's view has ${column}`);
  }
  assert.match(sent[4], /s\.branch = 'main' ORDER BY s\.started_at DESC/);
});

// protects: a quality tool unreachable over the server, or a name that could break out of its SQL literal answered (#1269)
test('#1269 the quality tools II over the server: each answers from the installed journal, a bad dir or branch refused', async () => {
  const live = product('quality2', `RT_DEPLOYMENT=quality2\nRT_GCP_PROJECT=none\nRT_REPO_OWNER=${OWNER}\nRT_REPO_NAME=quality2\n`);
  journalAt(stateOf('quality2'), withRepo(QUALITY_TESTS, `${OWNER}/quality2`));
  const { replies } = await raw(['--product', live], [call(1, 'tests_trend', { days: 5 }), call(2, 'coverage', { dir: 'lib' }), call(3, 'flaky_files'), call(4, 'slowest_files', { top: 1 }), call(5, 'static_analysers'), call(6, 'coverage', { dir: "lib'--" }), call(7, 'static_analysers', { branch: 7 })], { env: envOf(true) });
  const [trend, cov, flaky, slow, stat, badDir, badBranch] = replies.sort((a, b) => a.id - b.id).map(answerOf);
  assert.deepEqual([trend.journal.store, viewOf(trend.journal.read), trend.days.reduce((/** @type {number} */ n, /** @type {any} */ d) => n + d.runs, 0)], ['sqlite', 'v_tests_trend', 2]);
  assert.deepEqual([cov.dir, cov.builds.map((/** @type {any} */ b) => b.lines_pct)], ['lib', [70]]);
  assert.deepEqual(flaky.files.map((/** @type {any} */ f) => f.path), ['a.test.mjs']);
  assert.deepEqual(slow.files.map((/** @type {any} */ f) => f.path), ['b.test.mjs']);
  assert.deepEqual([stat.branch, stat.run_id, stat.findings.length], ['main', 's-new', 2]);
  assert.match(badDir, /dir is a plain name/);
  assert.match(badBranch, /branch is a plain name/);
});

// protects: the depot tool listing otherwise than the train-depot skill, losing a hold, or closing or writing anything on its way (#1113)
test('#1113 depot: two arrived trains, the one with an open migration step and its hold, the other done, oldest first, nothing written', async () => {
  const depot = product('depot', `RT_DEPLOYMENT=depot\nRT_GCP_PROJECT=none\nRT_REPO_OWNER=${OWNER}\nRT_REPO_NAME=depot\n`);
  const trains = [
    { train_issue: 880, state: 'arrived', state_at: AT, kind: 'standard', short_name: 'Done', version: '0.8.8', arrived_at: AT },
    { train_issue: 890, state: 'arrived', state_at: AT, kind: 'standard', short_name: 'Owed', version: '0.8.9', arrived_at: AT },
  ];
  const input = (/** @type {number} */ train, /** @type {string} */ name, /** @type {string} */ value) => ({ train_issue: train, input: name, value, said_at: AT });
  const rows = {
    trains,
    cars: [], reviews: [], tests: [], costs: [], gates: [], handbacks: [],
    steps: [{ step_id: '890:m1', train_issue: 890, status: 'open', title: 'Apply the migration', ts: AT, kind: 'migration', blocks: 'next train' }, { step_id: '880:m1', train_issue: 880, status: 'done', title: 'Flip the flag', ts: AT, kind: 'decision' }],
    inputs: [
      ...[880, 890].flatMap((n) => [input(n, 'go', 'x'), input(n, 'closeout', `#${n + 5}`)]),
      input(880, 'manual', 'done'), input(880, 'closeout_boxes', '9 boxes'),
      input(890, 'manual', 'open'), input(890, 'closeout_boxes', '15 boxes, open 2b 3'), input(890, 'blocks:892', 'next train'),
    ],
  };
  const ledger = { at: AT, answer: { ok: false, envs: { dev: { missing: [] }, prod: { missing: ['20261101000000_x.sql'] } } } };
  const state = { by: /** @type {const} */ ('reader'), at: AT, repo: `${OWNER}/depot`, deployment: 'depot', rowsAt: AT, journalError: null, dispatcher: null, beats: {}, lanes: {}, versions: null, closeoutReviewers: null, inputs: null, inputsAt: null, status: { rows, error: null }, inbox: { rows: [], at: AT, error: null }, productLabel: null, telemetry: null, ledger, previous: null };
  fs.mkdirSync(stateOf('depot'), { recursive: true });
  fs.writeFileSync(path.join(stateOf('depot'), 'snapshot.json'), JSON.stringify(build({ trains }, state)));
  const before = treeOf(stateOf('depot'));
  const { replies } = await raw(['--product', depot], [call(1, 'depot'), call(2, 'depot', { train: 999 })], { env: envOf(true) });
  const [got, wrong] = replies.sort((a, b) => a.id - b.id).map(answerOf);
  assert.deepEqual(got.trains.map((/** @type {any} */ t) => [t.train, t.depot, t.manual.open.map((/** @type {any} */ s) => [s.what, s.kind, s.blocks])]), [[880, 'done', []], [890, 'open', [['890:m1 "Apply the migration"', 'migration', 'next train']]]]);
  assert.deepEqual(got.trains[1].closeout.holds, ['step 3 open', '890:m1 "Apply the migration" open'], 'step 2b counts done once arrived');
  assert.deepEqual(got.trains[1].closeout.hold_items.map((/** @type {any} */ h) => [h.hold, h.box, h.step_id, h.kind, h.text]), [['box', '3', null, null, 'step 3 open'], ['step_open', null, '890:m1', 'migration', '890:m1 "Apply the migration" open']], '#1262');
  assert.deepEqual(got.trains[0].closeout.holds, [], 'the done train may close: the skill closes it, never this tool');
  assert.deepEqual(got.trains[1].holds_next.map((/** @type {any} */ d) => [d.train, d.holds.map((/** @type {any} */ h) => h.from)]), [[null, ['blocks:892', 'migration-ledger']]], 'the next train, held by the marked sub-issue and the ledger gap');
  assert.deepEqual(got.trains[0].holds_next, []);
  assert.match(wrong, /train #999 is not in the depot/);
  assert.deepEqual(treeOf(stateOf('depot')), before, 'nothing written');
});

// protects: a request's own metadata ignored, so a 2026 client is answered in 2025's shape or an unknown revision served
test('#834 each request\'s _meta governs its answer; an unknown revision, tool, method or line is refused by its code', async () => {
  const modern = { [VERSION_KEY]: MODERN[0], 'io.modelcontextprotocol/clientCapabilities': {} };
  const { replies, code } = await raw(['--product', first], [
    { jsonrpc: '2.0', id: 1, method: 'server/discover', params: { _meta: modern } },
    { jsonrpc: '2.0', id: 2, method: 'tools/list', params: { _meta: modern } },
    { jsonrpc: '2.0', id: 3, method: 'tools/list' },
    { jsonrpc: '2.0', id: 4, method: 'tools/list', params: { _meta: { [VERSION_KEY]: '2099-01-01' } } },
    call(5, 'no_such_tool'),
    { jsonrpc: '2.0', id: 6, method: 'resources/list' },
    'not json',
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    call(7, 'car', { car: 'x' }, modern),
  ]);
  assert.equal(code, 0);
  const by = new Map(replies.map((r) => [r.id, r]));
  assert.deepEqual(by.get(1).result.supportedVersions, [...MODERN, ...LEGACY]);
  assert.equal(by.get(1).result._meta[SERVER_KEY].name, 'rational-trains-status');
  assert.deepEqual([by.get(2).result.ttlMs, by.get(2).result.cacheScope, by.get(2).result.resultType], [0, 'private', 'complete']);
  assert.deepEqual([by.get(3).result.ttlMs, by.get(3).result._meta], [undefined, undefined]);
  assert.deepEqual([by.get(4).error.code, by.get(4).error.data], [UNSUPPORTED_VERSION, { supported: [...MODERN, ...LEGACY], requested: '2099-01-01' }]);
  assert.equal(by.get(5).error.code, -32602);
  assert.equal(by.get(6).error.code, -32601);
  assert.equal(by.get(null).error.code, -32700);
  assert.deepEqual([by.get(7).result.isError, by.get(7).result._meta[SERVER_KEY].name], [true, 'rational-trains-status']);
  assert.match(answerOf(by.get(7)), /car is an issue number/);
  assert.equal(replies.length, 8, 'a notification has no reply');
});

// protects: a read that upgrades an older journal or makes a missing one, or says nothing of either
test('#834 the real read-only adapter: an older journal named, a missing one left missing, nothing written either way', async () => {
  const older = product('older', `RT_DEPLOYMENT=older\nRT_GCP_PROJECT=none\nRT_REPO_OWNER=${OWNER}\nRT_REPO_NAME=older\n`);
  journalAt(stateOf('older'), { cars: [{ pr: 1, recorded_at: AT, source: 't', car_issue: 2, train_issue: 3, state: 'MERGED' }] }, { views: false });
  const missing = product('missing', `RT_DEPLOYMENT=missing\nRT_GCP_PROJECT=none\nRT_REPO_OWNER=${OWNER}\nRT_REPO_NAME=missing\n`);
  for (const [dir, deployment, wants] of [[older, 'older', [/predates its table v_car_size_effect/, /predates its table cars_latest/]], [missing, 'missing', [/no SQLite journal here yet/, /no SQLite journal here yet/]]]) {
    const before = treeOf(stateOf(deployment));
    const { replies: got } = await raw(['--product', dir], [call(1, 'size_effect'), call(2, 'cost_per_car', { train: 3 }), call(3, 'status')], { env: envOf(true) });
    const replies = got.sort((a, b) => a.id - b.id);
    assert.deepEqual(replies.map((r) => r.result.isError), [true, true, true]);
    assert.match(answerOf(replies[0]), wants[0]);
    assert.match(answerOf(replies[1]), wants[1]);
    assert.match(answerOf(replies[2]), /no snapshot here yet .*snapshot\.mjs --now` writes one/);
    assert.deepEqual(treeOf(stateOf(deployment)), before, `${deployment}: nothing made or changed`);
  }
  assert.equal(fs.existsSync(stateOf('missing')), false);
});

// protects: a plugin's server reading the plugin cache's settings, or one product's snapshot and journal for another's
test('#834 launched from a plugin cache into two products: each its own snapshot and journal, though their issues overlap', async () => {
  const cache = tmp('plugin-cache');
  fs.mkdirSync(path.join(cache, 'train', 'status'), { recursive: true });
  for (const file of ['mcp-server.mjs', 'copy-place.mjs']) fs.copyFileSync(path.join(ROOT, 'train', 'status', file), path.join(cache, 'train', 'status', file));
  const server = path.join(cache, 'train', 'status', 'mcp-server.mjs');
  const repos = { alpha: `${OWNER}/alpha`, beta: `${OWNER}/beta` };
  const car = (/** @type {string} */ repo) => ({ pr: 1901, recorded_at: AT, source: 't', car_issue: 901, train_issue: 900, state: 'MERGED', branch: 'feat/901-x', opened_at: AT, repo });
  const cost = (/** @type {string} */ repo, /** @type {string} */ api) => ({ pr: 1901, recorded_at: AT, source: 't', api_price_usd: api, repo });
  const dirs = {};
  for (const [name, api] of [['alpha', '2.000'], ['beta', '5.000']]) {
    dirs[name] = product(name, `RT_DEPLOYMENT=${name}\nRT_GCP_PROJECT=none\nRT_REPO_OWNER=${OWNER}\nRT_REPO_NAME=${name}\n`);
    fs.mkdirSync(stateOf(name), { recursive: true });
    fs.writeFileSync(path.join(stateOf(name), 'snapshot.json'), JSON.stringify(snapshotOf({ deployment: name, repo: repos[name], road: `${name} road`, api })));
    journalAt(stateOf(name), { cars: [car(repos[name]), ...(name === 'alpha' ? [car(repos.beta)] : [])], car_costs: [cost(repos[name], api), ...(name === 'alpha' ? [cost(repos.beta, '99.000')] : [])] });
  }
  for (const [name, usd] of [['alpha', 2], ['beta', 5]]) {
    const before = treeOf(stateOf(name));
    const { replies, code } = await raw(['--product', dirs[name]], [call(1, 'train', { train: 900 }), call(2, 'cost_per_car', { train: 900 })], { env: envOf(true), cwd: cache, server });
    assert.equal(code, 0);
    const [train, costs] = replies.sort((a, b) => a.id - b.id).map(answerOf);
    assert.equal(train.snapshot.deployment, name);
    assert.equal(train.snapshot.file, path.join(stateOf(name), 'snapshot.json'));
    assert.equal(train.train.short_name, `${name} road`);
    assert.deepEqual(costs.cars.map((/** @type {any} */ c) => [c.car, c.api_price_usd]), [[901, usd]]);
    assert.deepEqual(treeOf(stateOf(name)), before);
  }
  const bare = tmp('no-copy');
  fs.mkdirSync(path.join(bare, '.git'));
  const none = await raw(['--product', bare], [call(1, 'status')], { cwd: cache, server });
  assert.match(answerOf(none.replies[0]), /holds no copy of Rational Trains yet/);
  const http = await raw(['--http'], [], { cwd: cache, server });
  assert.equal(http.code, 2);
  assert.match(http.err, /the HTTP adapter is not deployed/);
});

// protects: a plugin launch line with a `:-` default, which Claude Code fills from its own environment, not the plugin (#1102)
test('#1102 the plugin names its root and the project as Claude Code substitutes them, with no `:-` default', () => {
  const mcp = JSON.parse(fs.readFileSync(path.join(ROOT, '.mcp.json'), 'utf8'));
  for (const server of Object.values(mcp.mcpServers)) for (const value of [server.command, ...(server.args ?? [])]) assert.doesNotMatch(value, /\$\{CLAUDE_(PLUGIN_ROOT|PROJECT_DIR):-/, value);
  assert.deepEqual(mcp.mcpServers.trains.args.map((/** @type {string} */ a) => a.startsWith('${CLAUDE_PLUGIN_ROOT}/')), [true, true, false, false]);
});

// protects: a tool that writes, calls the tracker, or a registration the plugin does not ship
test('#834 the server\'s own code writes nothing (its one write is say.mjs\'s, #1941) and calls no tracker; the plugin registers it, and this repository rejects its project twin', () => {
  const source = fs.readFileSync(SERVER, 'utf8');
  assert.doesNotMatch(source, /\bgh\b|github|writeFile|appendFile|mkdir|rename|unlink|rmSync|child_process/i);
  const mcp = JSON.parse(fs.readFileSync(path.join(ROOT, '.mcp.json'), 'utf8'));
  assert.deepEqual([mcp.mcpServers.trains.command, ...mcp.mcpServers.trains.args], ['sh', '${CLAUDE_PLUGIN_ROOT}/bin/rt-node', '${CLAUDE_PLUGIN_ROOT}/train/status/mcp-server.mjs', '--product', '${CLAUDE_PROJECT_DIR}']);
  const settings = path.join(ROOT, '.claude', 'settings.json');
  if (fs.existsSync(path.join(ROOT, '.claude-plugin'))) assert.deepEqual(JSON.parse(fs.readFileSync(settings, 'utf8')).disabledMcpjsonServers, ['trains']);
});

const HEALTH_AT = new Date('2026-11-18T12:00:00.000Z');
const minAgo = (/** @type {number} */ min, now = HEALTH_AT) => new Date(now.getTime() - min * 60_000).toISOString();
const stamp = (/** @type {string} */ iso) => `${iso.slice(0, 19)}Z`;
const busyLine = (/** @type {string} */ iso) => `${stamp(iso)} | - | idle | idle: no ready train | activation: nothing activated, an activation runs: it holds /h/.rational-trains/activation.lock (exit 3)`;
const idleLine = (/** @type {string} */ iso) => `${stamp(iso)} | - | idle | idle: no ready train | worktrees: 0 removed`;
const versionsOf = (/** @type {any} */ dispatcher, /** @type {any} */ train = null) => ({ rt: '0.9.1', main: { version: '0.9.1', sha: 'abcdef12' }, dispatcher: { installed: true, version: '0.9.0', endedAt: null, minutes: [6, 26, 46], ...dispatcher }, train, line: '' });
const beatOf = (/** @type {string} */ at, train = 900) => ({ train, at, line: '1 of 2 done; in progress: #902', inProgress: [{ car: 902, lane: 1 }], repo: REPO });
const dayOf = (/** @type {number} */ days, now = HEALTH_AT) => new Date(now.getTime() - days * 864e5).toISOString().slice(0, 10);
const costDays = (/** @type {number[]} */ usds, now = HEALTH_AT) => usds.map((cost_usd, i) => ({ day: dayOf(usds.length - 1 - i, now), cost_usd }));
const reviewOf = (/** @type {string} */ who, /** @type {number} */ pr, /** @type {number} */ min, /** @type {string | null} */ failed = null) => ({ reviewer_key: who, pr, landed_at: minAgo(min), failed });
const rung = (/** @type {string} */ mark, /** @type {string} */ name, /** @type {string} */ text) => ({ mark, rung: name, text });
function journalQuiet() {
  return {
    reviewers: { from: 'review_runs_facts', value: [reviewOf('sonnet', 1905, 60), reviewOf('deepseek_agentic', 1905, 60), reviewOf('deepseek_agentic', 1904, 120, 'balance'), reviewOf('deepseek_agentic', 1903, 180)] },
    costs: { from: 'test_runs_latest', value: costDays(Array(15).fill(22)) },
    nightly: { from: 'test_runs_latest', value: [{ run_id: 'n2', started_at: minAgo(600), verdict: 'PASSED', report_url: null }, { run_id: 'n1', started_at: minAgo(2040), verdict: 'FAILED', report_url: null }] }, vulnerabilities: { from: 'static_findings_latest', value: { rows: [{ run_id: 'n2', started_at: minAgo(600), tool: 'osv', kind: 'tool', status: 'ok' }], tools: [{ tool: 'osv', metrics: ['*'] }] } },
    usage: { from: 'usage_reads_latest', value: [{ account: null, reading_at: minAgo(5), five_hour_left_pct: 40, five_hour_resets_at: minAgo(-120), weekly_left_pct: 30, weekly_resets_at: minAgo(-3000) }] },
    trains: { from: 'trains_latest', value: [{ train_issue: 900, state: 'running', state_at: minAgo(600) }, { train_issue: 890, state: 'arrived', state_at: minAgo(3000) }] },
    newest: { from: 'car_events', value: [{ name: 'car_events', newest: minAgo(20) }, { name: 'gate_runs', newest: minAgo(200) }, { name: 'train_events', newest: null }] },
    probes: { from: 'probe_runs_latest', value: [{ target: 'app', recorded_at: minAgo(5), ok: true }, { target: 'app', recorded_at: minAgo(10), ok: false, reason: 'HTTP 502' }] },
    rides: { from: 'ride_check', value: [{ train: 890, state_at: minAgo(3000), link: null, from: 'ride_check', rungs: [rung('✅', 'cars', '#891: PR #1891 merged'), rung('✅', 'close-out', '#895 closed')] }] },
    reserves: { fiveHour: 10, weekly: 10 },
    repo: REPO,
  };
}
const QUIET = {
  now: HEALTH_AT,
  health: { from: '/s/health.json', value: { version: '0.9.1', sha: 'a'.repeat(40), verdict: 'health_passed', check: null, at: minAgo(60) } },
  versions: { from: 'snapshot', value: versionsOf({ behind: 0 }) },
  beats: { from: '/s', value: [{ file: '/s/heartbeat-900.json', train: 900, beat: beatOf(minAgo(5)) }] },
  clock: null,
  log: { from: '/l/dispatcher.log', value: `${[idleLine(minAgo(45)), busyLine(minAgo(25)), idleLine(minAgo(5))].join('\n')}\n` },
  lastTick: null,
  paused: { from: '/s/dispatch-paused.json', value: null },
  journal: { from: 'the SQLite journal' }, pull: { from: '/s', value: { record: null } },
  lastGood: minAgo(5), schedule: { from: 'the crontab', value: { scripts: [{ file: '/w/rational-trains/train/dispatch.sh', there: true }], primary: '/p' } }, limits: { from: '/s', value: [] },
  ...journalQuiet(),
};
const MACHINE = ['deployment_health', 'version', 'conductor', 'activation_lock', 'paused', 'journal'];
const JOURNAL = ['reviewers', 'test_cost', 'nightly_coverage', 'nightly_vulnerability', 'usage', 'journal_rows', 'probe', 'ride_check'];
const SCHEDULE = /** @type {[string, boolean]} */ (['dispatcher_schedule', true]), UPGRADE = /** @type {[string, boolean]} */ (['upgrade_window', true]), LIMIT = /** @type {[string, boolean]} */ (['github_limit', true]), SIGNALS = [...MACHINE, 'journal_pull', ...JOURNAL, SCHEDULE[0], UPGRADE[0], LIMIT[0]];
const marks = (/** @type {any} */ h) => h.checked.map((/** @type {any} */ c) => [c.signal, c.ok]);

// protects: a broken machine signal that stays quiet, a quiet one that cries, or the order red first then oldest (#1270)
test('#1270 health: each machine signal red on its fixture, quiet on the other, red first then the oldest', () => {
  const calm = healthOf(QUIET);
  assert.deepEqual([calm.findings, marks(calm)], [[], SIGNALS.map((s) => [s, true])], JSON.stringify(calm.checked));
  const red = healthOf({
    ...QUIET,
    health: { ...QUIET.health, value: { ...QUIET.health.value, verdict: 'health_failed', check: 'smoke', at: minAgo(50) } },
    versions: { from: 'snapshot', value: versionsOf({ behind: 3, movedAt: minAgo(120) }) },
    beats: { from: '/s', value: [{ file: '/s/heartbeat-900.json', train: 900, beat: beatOf(minAgo(40)) }] },
    log: { from: '/l/dispatcher.log', value: `${[idleLine(minAgo(65)), busyLine(minAgo(45)), busyLine(minAgo(25)), busyLine(minAgo(5))].join('\n')}\n` },
    paused: { from: '/s/dispatch-paused.json', value: { json: { owner: 'health', token: 't1', at: minAgo(55), reason: 'health: smoke after v0.9.1' }, at: minAgo(55) } },
    journal: { from: 'the SQLite journal', why: 'there is no SQLite journal here yet' },
  });
  assert.deepEqual(red.findings.map((/** @type {any} */ f) => [f.signal, f.severity, f.since]), [['version', 'red', minAgo(120)], ['paused', 'red', minAgo(55)], ['deployment_health', 'red', minAgo(50)], ['activation_lock', 'red', `${stamp(minAgo(45))}`], ['conductor', 'red', minAgo(40)], ['journal', 'red', minAgo(5)]]);
  assert.deepEqual(marks(red), [...MACHINE.map((s) => [s, false]), ...['journal_pull', ...JOURNAL].map((s) => [s, true]), SCHEDULE, UPGRADE, LIMIT]);
  const by = Object.fromEntries(red.findings.map((/** @type {any} */ f) => [f.signal, f]));
  assert.match(by.conductor.what, /no heartbeat from train #900's conductor for 40 min/);
  assert.equal(by.conductor.link, `https://github.com/${REPO}/issues/900`);
  assert.match(by.activation_lock.what, /^3 ticks in a row lost the machine's activation lock/);
  assert.match(by.journal.what, /no SQLite journal here yet/);
  assert.ok(red.findings.every((/** @type {any} */ f) => f.id && f.source && f.what), 'each finding has its id, source and words');

  const amber = healthOf({
    ...QUIET,
    health: { ...QUIET.health, value: { ...QUIET.health.value, verdict: 'health_unknown', check: 'gate', at: minAgo(30) } },
    versions: { from: 'snapshot', value: versionsOf({ behind: 2, movedAt: minAgo(90) }, { number: 900, version: '0.9.0', mark: '🚆' }) },
    paused: { from: '/s/dispatch-paused.json', value: { json: { at: minAgo(70), reason: 'by hand' }, at: minAgo(70) } },
    journal: { from: 'the SQLite journal', why: 'disk I/O error' },
    lastGood: minAgo(1),
  });
  assert.deepEqual(amber.findings.map((/** @type {any} */ f) => [f.signal, f.severity]), [['journal', 'red'], ['version', 'amber'], ['paused', 'amber'], ['deployment_health', 'amber'], ['upgrade_window', 'info']]);
  assert.match(amber.findings[1].what, /catches up once #900 ends/);
  assert.match(amber.findings[2].what, /paused by its owner: by hand/);

  const tick = (/** @type {string} */ line) => healthOf({ ...QUIET, log: { from: '/l/dispatcher.log', value: `${[busyLine(minAgo(45)), busyLine(minAgo(25))].join('\n')}\n` }, lastTick: { at: minAgo(3), ok: true, line } });
  assert.deepEqual([tick(busyLine(minAgo(3))).findings.map((/** @type {any} */ f) => f.signal), tick(idleLine(minAgo(3))).findings], [['activation_lock'], []], "the snapshot's newer last tick extends or breaks the log's streak");
  const same = new Date(Date.parse(minAgo(25)) + 456).toISOString();
  assert.deepEqual(healthOf({ ...QUIET, log: { from: '/l/dispatcher.log', value: `${[busyLine(minAgo(45)), busyLine(minAgo(25))].join('\n')}\n` }, lastTick: { at: same, ok: true, line: busyLine(same) } }).findings, [], "the log's newest tick, its stamp cut to the second, is not counted twice");
});

// protects: a source that cannot be read passed as healthy instead of named with its reason (#1270)
test('#1270 health: an unreadable or missing source is ok null with its reason, never a pass', () => {
  const blind = healthOf({
    ...QUIET,
    health: { from: '/s/health.json', why: '/s/health.json cannot be read: EACCES' },
    versions: { from: 'snapshot', value: versionsOf({ behind: null }) },
    beats: { from: '/s', value: [{ file: '/s/heartbeat-900.json', train: 900, beat: null }, { file: '/s/heartbeat-901.json', train: 901, beat: { ...beatOf('soon', 901) } }] },
    log: { from: '/l/dispatcher.log', why: '/l/dispatcher.log is not there: no tick has been logged' },
    paused: { from: '/s/dispatch-paused.json', why: '/s/dispatch-paused.json cannot be read: EISDIR' },
  });
  assert.deepEqual([blind.findings, marks(blind)], [[], [...MACHINE.slice(0, 5).map((s) => [s, null]), ...['journal', 'journal_pull', ...JOURNAL].map((s) => [s, true]), SCHEDULE, [UPGRADE[0], null], LIMIT]]);
  const why = Object.fromEntries(blind.checked.map((/** @type {any} */ c) => [c.signal, c.why]));
  assert.match(why.deployment_health, /EACCES/);
  assert.match(why.version, /could not be counted/);
  assert.match(why.conductor, /heartbeat-900\.json, heartbeat-901\.json cannot be read as a heartbeat with its time/);
  assert.match(why.activation_lock, /no tick has been logged; the snapshot's last tick is not there either/);
  const none = healthOf({ ...QUIET, health: { from: '/s/health.json', value: null }, versions: { from: 'snapshot', why: 'no snapshot here yet' }, log: { from: '/l/dispatcher.log', value: 'not a tick\n' } });
  assert.deepEqual(marks(none).slice(0, 4), [['deployment_health', null], ['version', null], ['conductor', true], ['activation_lock', null]]);
  assert.equal(marks(healthOf({ ...QUIET, versions: { from: 'snapshot', value: versionsOf({ installed: false, behind: null }) } }))[1][1], null);

  const dir = tmp('health-reads');
  fs.writeFileSync(path.join(dir, 'health.json'), '{"verdict":');
  fs.mkdirSync(path.join(dir, 'dispatch-paused.json'));
  fs.writeFileSync(path.join(dir, 'heartbeat-900.json'), JSON.stringify(beatOf(minAgo(1))));
  fs.writeFileSync(path.join(dir, 'heartbeat-901.json'), 'half');
  const reads = machineReads({ stateDir: () => dir, beatDir: () => dir, log: () => path.join(dir, 'none.log'), train: 900 });
  assert.match(reads.health.why ?? '', /health\.json cannot be read: not JSON/);
  assert.match(reads.paused.why ?? '', /EISDIR/);
  assert.deepEqual(reads.beats.value.map((/** @type {any} */ b) => [b.train, b.beat?.at]), [[900, minAgo(1)]], 'only the train asked for');
  assert.match(reads.log.why ?? '', /none\.log is not there/);
  const gone = machineReads({ stateDir: () => path.join(dir, 'gone'), beatDir: () => path.join(dir, 'gone'), log: () => { throw new Error('RT_DEPLOYMENT is not a name'); } });
  assert.deepEqual([gone.health.value, gone.paused.value, gone.beats.value, gone.log.why], [null, null, [], '? cannot be read: RT_DEPLOYMENT is not a name']);
});

// protects: the health tool unreachable over the server, reading another deployment's files, or writing on its way (#1270)
test('#1270 health over the server: the machine files of this deployment, a train narrowing its conductor, nothing written', async () => {
  const live = product('health', `RT_DEPLOYMENT=health\nRT_GCP_PROJECT=none\nRT_REPO_OWNER=${OWNER}\nRT_REPO_NAME=health\n`);
  const state = stateOf('health');
  const now = new Date();
  fs.mkdirSync(state, { recursive: true });
  const snap = snapshotOf({ deployment: 'health', repo: `${OWNER}/health` });
  snap.status.deployment.versions = versionsOf({ behind: 4, movedAt: minAgo(180, now) });
  snap.last_tick = { at: minAgo(2, now), ok: true, line: busyLine(minAgo(2, now)) };
  fs.writeFileSync(path.join(state, 'snapshot.json'), JSON.stringify(snap));
  fs.writeFileSync(path.join(state, 'health.json'), JSON.stringify({ version: '0.9.1', sha: 'b'.repeat(40), verdict: 'health_failed', check: 'smoke', at: minAgo(100, now) }));
  fs.writeFileSync(path.join(state, 'dispatch-paused.json'), JSON.stringify({ at: minAgo(90, now), reason: 'by hand' }));
  fs.writeFileSync(path.join(state, 'heartbeat-900.json'), JSON.stringify(beatOf(minAgo(60, now))));
  journalAt(state, { trains: [trainStateRow({ train: 890, state: 'arrived', version: '0.8.9', source: 'fixture', recordedAt: minAgo(300, now) })].map((r) => ({ ...r, repo: `${OWNER}/health` })) });
  const log = path.join(tmp('health-log'), 'dispatcher-health.log');
  fs.writeFileSync(log, `${[busyLine(minAgo(40, now)), busyLine(minAgo(20, now))].join('\n')}\n`);
  const before = [treeOf(state), treeOf(path.dirname(log))];
  const { replies } = await raw(['--product', live], [call(1, 'health'), call(2, 'health', { train: 901 }), call(3, 'health', { train: 0 })], { env: { ...envOf(true), DISPATCH_LOG: log } });
  const [all, other, wrong] = replies.sort((a, b) => a.id - b.id).map(answerOf);
  assert.equal(all.snapshot.deployment, 'health');
  assert.deepEqual(all.findings.map((/** @type {any} */ f) => [f.signal, f.severity]), [['ride_check', 'red'], ['version', 'red'], ['deployment_health', 'red'], ['conductor', 'red'], ['activation_lock', 'red'], ['paused', 'amber']], JSON.stringify(all.checked));
  assert.deepEqual([all.findings[0].what, all.findings[0].link], ["train #890's ride check: ❌ states: arrived without draft, ready, running", `https://github.com/${OWNER}/health/issues/890`], "#1271: the arrived train's ride read through ride_check");
  assert.deepEqual(all.checked.find((/** @type {any} */ c) => c.signal === 'journal'), { signal: 'journal', ok: true, why: '`trains_latest` in the SQLite journal answered', revision: 1 });
  const journalMarks = Object.fromEntries(all.checked.filter((/** @type {any} */ c) => JOURNAL.includes(c.signal)).map((/** @type {any} */ c) => [c.signal, [c.ok, c.why]]));
  assert.deepEqual(Object.keys(journalMarks), JOURNAL, '#1271: the journal signals read over the server');
  assert.deepEqual(JOURNAL.map((s) => journalMarks[s][0]), [true, null, null, null, null, true, null, false], JSON.stringify(journalMarks));
  assert.equal(all.findings.find((/** @type {any} */ f) => f.signal === 'deployment_health').source, path.join(state, 'health.json'));
  assert.deepEqual([other.train, other.findings.some((/** @type {any} */ f) => f.signal === 'conductor')], [901, false]);
  assert.match(wrong, /train is an issue number/);
  assert.deepEqual([treeOf(state), treeOf(path.dirname(log))], before, 'nothing written');

  const bare = product('nohealth', `RT_DEPLOYMENT=nohealth\nRT_GCP_PROJECT=none\nRT_REPO_OWNER=${OWNER}\nRT_REPO_NAME=nohealth\n`);
  const empty = answerOf((await raw(['--product', bare], [call(1, 'health')], { env: { ...envOf(true), DISPATCH_LOG: path.join(tmp('nolog'), 'none.log') } })).replies[0]);
  assert.deepEqual([empty.snapshot, empty.findings.map((/** @type {any} */ f) => f.signal), marks(empty).filter(([s]) => s !== SCHEDULE[0])], [null, ['journal'], [['deployment_health', null], ['version', null], ['conductor', true], ['activation_lock', null], ['paused', true], ['journal', false], ['journal_pull', true], ...JOURNAL.map((s) => [s, null]), [UPGRADE[0], null], LIMIT]]);
  assert.match(empty.checked.find((/** @type {any} */ c) => c.signal === 'reviewers').why, /review_runs_facts cannot be read: there is no SQLite journal here yet/);
});

const pick = (/** @type {any} */ h, /** @type {string[]} */ only) => h.findings.filter((/** @type {any} */ f) => only.includes(f.signal)).map((/** @type {any} */ f) => [f.signal, f.severity, f.what, f.since, f.link]);
const listed = (/** @type {string} */ from, /** @type {any[]} */ value) => ({ from, value });
const W46_REVIEWS = [1354, 1353, 1352, 1351, 1350].flatMap((pr, i) => [reviewOf('sonnet', pr, 60 + i * 120), reviewOf('deepseek_agentic', pr, 60 + i * 120, 'balance'), ...(i < 4 ? [reviewOf('kimi_agentic', pr, 60 + i * 120, 'quota')] : [])]);
const W46_COSTS = [...[21.9, 22.4, 23.1, 20.8, 22.6, 22.0, 23.2, 22.3, 21.5].map((cost_usd, i) => ({ day: `2026-11-${String(4 + i).padStart(2, '0')}`, cost_usd })), ...[98.4, 104.7, 109.2, 101.3, 99.8, 106.1].map((cost_usd, i) => ({ day: `2026-11-${13 + i}`, cost_usd }))];

// protects: a journal signal that stays quiet on its breakage, or the weekly report's W46 findings (DeepSeek and Kimi failing, the test cost) not red here (#1271)
test('#1271 health: each journal signal red on its fixture, the W46 reviewers and test cost among them, red first then the oldest', () => {
  const red = healthOf({
    ...QUIET,
    reviewers: listed('review_runs_facts', W46_REVIEWS),
    costs: listed('test_runs_latest', W46_COSTS),
    nightly: listed('test_runs_latest', [{ run_id: 'n3', started_at: minAgo(120), verdict: 'FAILED', report_url: 'https://r/n3' }, { run_id: 'n2', started_at: minAgo(1560), verdict: 'FAILED' }, { run_id: 'n1', started_at: minAgo(3000), verdict: 'PASSED' }]), vulnerabilities: { from: 'static_findings_latest', value: { rows: ['tool', 'rule'].map((kind) => ({ run_id: 'n3', started_at: minAgo(120), report_url: 'https://r/n3', tool: 'osv', kind, rule: 'high', status: 'ok', severity: 'high', count: 1, baseline: 0, held: true })), tools: [{ tool: 'osv', metrics: ['*'] }] } },
    usage: listed('usage_reads_latest', [
      { account: 'main', reading_at: minAgo(2), five_hour_left_pct: 4.2, five_hour_resets_at: minAgo(-90), weekly_left_pct: 6, weekly_resets_at: minAgo(-2880) },
      { account: 'main', reading_at: minAgo(30), five_hour_left_pct: 12, five_hour_resets_at: minAgo(-60), weekly_left_pct: 8, weekly_resets_at: minAgo(-2880) },
      { account: 'main', reading_at: minAgo(600), five_hour_left_pct: 60, five_hour_resets_at: minAgo(-10), weekly_left_pct: 11, weekly_resets_at: minAgo(-2880) },
      { account: 'second', reading_at: minAgo(3), five_hour_left_pct: null, weekly_left_pct: null },
    ]),
    newest: listed('car_events', [{ name: 'car_events', newest: minAgo(240) }, { name: 'gate_runs', newest: minAgo(300) }, { name: 'train_events', newest: null }]),
    probes: listed('probe_runs_latest', [{ target: 'app', recorded_at: minAgo(5), ok: false, reason: 'HTTP 502, not 200' }, { target: 'site', recorded_at: minAgo(5), ok: true }, { target: 'app', recorded_at: minAgo(10), ok: false, since: minAgo(15) }, { target: 'app', recorded_at: minAgo(15), ok: false }, { target: 'app', recorded_at: minAgo(20), ok: true }]),
    rides: listed('ride_check', [{ train: 890, state_at: minAgo(3000), link: 'https://t/890', from: 'ride_check', rungs: [rung('❌', 'tests', '#891: no run PASSED'), rung('❌', 'tests', '#892: no run'), rung('✅', 'cars', '#891: PR #1891 merged')] }, { train: 880, state_at: minAgo(4000), link: null, from: 'ride_check', rungs: [rung('✅', 'cars', '#881')] }]),
  });
  assert.deepEqual(marks(red), [...[...MACHINE, 'journal_pull'].map((s) => [s, true]), ...JOURNAL.map((s) => [s, false]), SCHEDULE, UPGRADE, LIMIT], JSON.stringify(red.checked));
  assert.deepEqual(pick(red, JOURNAL), [
    ['ride_check', 'red', "train #890's ride check: ❌ tests: #891: no run PASSED; ❌ tests: #892: no run", minAgo(3000), 'https://t/890'],
    ['nightly_coverage', 'red', 'the nightly coverage build is red: n3 FAILED, red since n2', minAgo(1560), 'https://r/n3'],
    ['journal_rows', 'red', "no car_events, gate_runs or train_events row for 4 h while #900 runs: the journal's writers may have stopped", minAgo(240), null], ['nightly_vulnerability', 'red', 'the nightly build n3 found 1 high vulnerability (osv, 0 allowed)', minAgo(120), 'https://r/n3'],
    ['usage', 'red', `main's weekly window has 6.0% left, under its 10% reserve, until it resets at ${minAgo(-2880)}: the gate holds every car`, minAgo(30), null],
    ['probe', 'red', 'app is down: HTTP 502, not 200', minAgo(15), null],
    ['test_cost', 'amber', 'the cloud test cost jumped on 2026-11-13: $98.40 against a median of $22.30 over the 7 days with runs before it (4.4×); 3 more day(s) since', '2026-11-13', null],
    ['reviewers', 'amber', 'deepseek_agentic failed on 5 of its last 5 cars (5 balance), since PR #1350', minAgo(540), `https://github.com/${REPO}/pull/1354`],
    ['reviewers', 'amber', 'kimi_agentic failed on 4 of its last 4 cars (4 quota), since PR #1351', minAgo(420), `https://github.com/${REPO}/pull/1354`],
    ['usage', 'amber', `main's 5-hour window has 4.2% left, under its 10% reserve, until it resets at ${minAgo(-90)}: the gate holds every car`, minAgo(2), null],
  ]);
  assert.equal(new Set(red.findings.map((/** @type {any} */ f) => f.id)).size, red.findings.length, 'one id per incident');
  const missing = healthOf({ ...QUIET, nightly: listed('test_runs_latest', [{ run_id: 'n1', started_at: minAgo(27 * 60), verdict: 'PASSED' }]) });
  assert.deepEqual(pick(missing, ['nightly_coverage']).map((f) => f.slice(0, 4)), [['nightly_coverage', 'red', 'no nightly coverage build for 27 h, over 26: the newest is n1 (a build that dies before its tests writes no row)', minAgo(27 * 60)]]);
});

// protects: a journal signal crying on what is not a breakage, or passing a source it could not read (#1271)
test('#1271 health: the journal signals stay quiet short of their thresholds and are ok null where their source is not read', () => {
  const mark = (/** @type {Record<string, any>} */ o, /** @type {string} */ signal) => healthOf({ ...QUIET, ...o }).checked.find((/** @type {any} */ c) => c.signal === signal);
  const some = W46_REVIEWS.filter((r) => r.reviewer_key === 'deepseek_agentic').map((r, i) => (i < 2 ? r : { ...r, failed: null }));
  assert.equal(mark({ reviewers: listed('r', some) }, 'reviewers').ok, true, '2 failed of 5 cars is not most');
  assert.equal(mark({ reviewers: listed('r', [reviewOf('kimi_agentic', 1, 10, 'quota')]) }, 'reviewers').ok, true, 'one failure is no streak');
  assert.match(mark({ costs: listed('c', W46_COSTS.slice(0, 5)) }, 'test_cost').why, /has 7 days with priced runs before it/);
  assert.equal(mark({ costs: listed('c', costDays([...Array(10).fill(0), 3])) }, 'test_cost').ok, true, 'a median of 0 is no base for a jump');
  assert.match(mark({ nightly: listed('test_runs_latest', []) }, 'nightly_coverage').why, /no coverage-daily build/);
  assert.deepEqual(['0 3 * * *', '30 2 * * 1-5', '0 3 * * 0,3', '0 3 * * */2', '0 3 1 * *', '0 3 * * MON', null].map(nightlyLimit), [26, 74, 98, 50, 26, 26, 26]);
  const friday = listed('test_runs_latest', [{ run_id: 'n1', started_at: minAgo(60 * 60), verdict: 'PASSED' }]);
  assert.deepEqual([mark({ nightly: friday, nightlyH: 74 }, 'nightly_coverage').ok, mark({ nightly: friday }, 'nightly_coverage').ok], [true, false], "a weekday cron's weekend is no missing build");
  const spent = [{ account: null, reading_at: minAgo(400), five_hour_left_pct: 2, five_hour_resets_at: minAgo(100), weekly_left_pct: 3, weekly_resets_at: minAgo(-60) }];
  assert.equal(mark({ usage: listed('u', spent), reserves: { fiveHour: 10, weekly: 0 } }, 'usage').ok, true, 'a 5-hour window reset since, a weekly reserve of 0 off');
  assert.equal(mark({ usage: listed('u', spent), reserves: null }, 'usage').ok, null);
  assert.match(mark({ usage: listed('u', [{ ...spent[0], five_hour_resets_at: null }]) }, 'usage').why, /5-hour window has 2\.0% left, under its 10% reserve, until it resets at a time the endpoint did not give/, 'an unknown reset keeps the window');
  assert.match(mark({ usage: listed('u', []) }, 'usage').why, /no usage read/);
  const lately = listed('trains_latest', [{ train_issue: 900, state: 'running', state_at: minAgo(60) }]);
  assert.equal(mark({ trains: lately, newest: listed('n', [{ name: 'car_events', newest: minAgo(6000) }]) }, 'journal_rows').ok, true, 'a train started an hour ago owes no row yet');
  assert.equal(mark({ trains: listed('t', []), newest: { from: 'n', why: 'down' } }, 'journal_rows').ok, true, 'no train runs');
  assert.deepEqual([mark({ trains: { from: 't', why: 'trains_latest cannot be read: x' } }, 'journal_rows').ok, mark({ trains: lately, newest: { from: 'n', why: 'car_events cannot be read: x' } }, 'journal_rows').ok], [null, null]);
  assert.match(mark({ probes: listed('p', []) }, 'probe').why, /no probe run/);
  assert.deepEqual(mark({ rides: listed('ride_check', [{ train: 890, why: 'no snapshot' }]) }, 'ride_check'), { signal: 'ride_check', ok: null, why: '#890: no snapshot', revision: 2, entities: { 890: null } });
  assert.equal(mark({ rides: listed('ride_check', []) }, 'ride_check').ok, true);
  assert.equal(mark({ rides: listed('ride_check', [{ train: 890, state_at: minAgo(60), link: null, from: 'ride_check', rungs: [rung('⚪', 'telemetry', 'off by choice')] }]) }, 'ride_check').ok, true, '#1419: telemetry off by choice is no finding');
});


const hAgo = (/** @type {number} */ h) => new Date(NOW - h * 3600e3).toISOString();
const noonOf = (/** @type {number} */ days) => `${new Date(NOW - days * 864e5).toISOString().slice(0, 10)}T12:00:00.000Z`;
const PAID_OUT = 'FAIL (exit 1, result: success (API 402), empty answer)';
const QUOTA_OUT = 'FAIL (exit 1, result: success (API 429), 429 on every try (11), empty answer)';
const runOf = (/** @type {number} */ pr, /** @type {string} */ reviewer, /** @type {string} */ gate, /** @type {number} */ h) => ({ pr, head: `h${pr}`, reviewer, round: 1, recorded_at: hAgo(h), source: 'fixture', gate });
const W46_JOURNAL = {
  cars: [9350, 9351, 9352, 9353, 9354].map((pr, i) => ({ pr, recorded_at: hAgo(50 - i * 10), source: 'fixture', car_issue: pr - 100, train_issue: 900, state: 'MERGED', opened_at: hAgo(50 - i * 10) })),
  review_runs: [9350, 9351, 9352, 9353, 9354].flatMap((pr, i) => [runOf(pr, 'sonnet', 'PASS (no findings)', 45 - i * 10), runOf(pr, 'deepseek_agentic', PAID_OUT, 45 - i * 10), ...(i ? [runOf(pr, 'kimi_agentic', QUOTA_OUT, 45 - i * 10)] : [])]),
  test_runs: [
    ...Array.from({ length: 20 }, (_, i) => 19 - i).map((d) => ({ run_id: `cost-${d}`, recorded_at: noonOf(d), source: 'fixture', started_at: noonOf(d), verdict: 'PASSED', from_summary: true, cost_usd: d <= 5 ? 100 : 22 })),
    { run_id: 'nightly-2', recorded_at: hAgo(3), source: 'fixture', started_at: hAgo(3), verdict: 'FAILED', from_summary: true, label: 'coverage-daily', coverage_build: true },
    { run_id: 'nightly-1', recorded_at: hAgo(27), source: 'fixture', started_at: hAgo(27), verdict: 'PASSED', from_summary: true, label: 'coverage-daily', coverage_build: true },
  ], static_findings: [['tool', '(tool)', null], ['rule', 'high', 1]].map(([kind, rule, count]) => ({ run_id: 'nightly-2', tool: 'osv', kind, rule, recorded_at: hAgo(3), source: 'fixture', status: 'ok', severity: count ? 'high' : null, count, baseline: count ? 0 : null, held: true, failed: true })),
  usage_reads: [{ read_id: 'u1', recorded_at: hAgo(1), source: 'gate', usage_from: 'live', account: 'main', reading_at: hAgo(1), five_hour_left_pct: 50, five_hour_resets_at: hAgo(-2), weekly_left_pct: 4, weekly_resets_at: hAgo(-48) }],
  trains: [...['draft', 'ready', 'running'].map((state) => trainStateRow({ train: 900, state, version: '0.9.0', source: 'fixture', recordedAt: hAgo(10) })), trainStateRow({ train: 890, state: 'arrived', version: '0.8.9', source: 'fixture', recordedAt: hAgo(30) })],
  car_events: [{ event_id: 'e1', recorded_at: hAgo(5), source: 'fixture', ts: hAgo(5), stage: 'merged', pr: 9354 }],
  gate_runs: [{ run_id: 'g1', recorded_at: hAgo(6), source: 'gate', verdict: 'GO' }],
  train_events: [{ event_id: '900:lease_taken:1', train_issue: 900, ts: hAgo(7), recorded_at: hAgo(7), source: 'fixture', stage: 'lease_taken' }],
  probe_runs: [{ target: 'app', recorded_at: hAgo(0.1), ok: false, status: 502, latency_ms: 40, reason: 'HTTP 502, not 200' }, { target: 'app', recorded_at: hAgo(0.2), ok: false, status: 502, latency_ms: 40 }, { target: 'app', recorded_at: hAgo(0.3), ok: true, status: 200, latency_ms: 40 }],
};
/** BigQuery's REST answer: every value text, a moment its epoch seconds. @param {any} v */
const restOf = (v) => (v == null ? null : typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v) ? String(Date.parse(v) / 1000) : String(v));

// protects: a journal signal read through SQL one store refuses, another deployment's rows counted, or a store's shape (text numbers, epoch seconds) misread (#1271)
test("#1271 health: the journal reads on the SQLite twins and from BigQuery's REST shape alike, scoped to the repository, W46 red on its recorded rows", async () => {
  const mine = withRepo(W46_JOURNAL, REPO);
  const fx = fixtureJournal({ rows: { ...mine, review_runs: [...mine.review_runs, ...withRepo({ r: [9350, 9351, 9352].map((pr) => runOf(pr, 'sonnet', QUOTA_OUT, 1)) }, 'someone/else').r] } });
  const ride = async (/** @type {number} */ train) => ({ journal: { read: ['trains', 'cars_latest'] }, rungs: [rung('❌', 'tests', `#${train + 1}: no run PASSED`)] });
  /** @type {string[]} */
  const sent = [];
  const sqlite = await journalReads({ ask: async (view, sql) => ({ journal: { read: view }, rows: fx.query(sql) }), ride });
  const rest = await journalReads({ ask: async (view, sql) => (sent.push(typeof sql === 'string' ? sql : sql.bigquery), { journal: { read: view }, rows: fx.query(sql).map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, restOf(v)]))) }), ride });
  const [a, b] = [sqlite, rest].map((reads) => healthOf({ ...QUIET, now: new Date(NOW), ...reads }));
  assert.deepEqual(marks(a).filter(([s]) => JOURNAL.includes(s)), JOURNAL.map((s) => [s, false]), JSON.stringify(a.checked));
  assert.deepEqual(b.findings, a.findings, "BigQuery's REST shape reads as the twin's");
  const what = Object.fromEntries(JOURNAL.map((s) => [s, a.findings.filter((/** @type {any} */ f) => f.signal === s).map((/** @type {any} */ f) => f.what)]));
  assert.deepEqual(what.reviewers, ['deepseek_agentic failed on 5 of its last 5 cars (5 balance), since PR #9350', 'kimi_agentic failed on 4 of its last 4 cars (4 quota), since PR #9351'], "the other repository's failing sonnet is not counted");
  assert.match(what.test_cost[0], new RegExp(`^the cloud test cost jumped on ${noonOf(5).slice(0, 10)}: \\$100\\.00 against a median of \\$22\\.00 over the 7 days with runs before it \\(4\\.5×\\); 3 more day\\(s\\) since$`));
  assert.deepEqual([what.nightly_coverage, what.usage.length, what.journal_rows.length, what.probe, what.ride_check], [['the nightly coverage build is red: nightly-2 FAILED'], 1, 1, ['app is down: HTTP 502, not 200'], ["train #890's ride check: ❌ tests: #891: no run PASSED"]]);
  assert.equal(a.findings.find((/** @type {any} */ f) => f.signal === 'journal_rows').since, hAgo(5));

  const pairs = journalSql('Europe/Berlin');
  assert.deepEqual(Object.fromEntries(Object.entries(pairs).map(([k, [view]]) => [k, view])), { reviewers: 'review_runs_facts', costs: 'test_runs_latest', nightly: 'test_runs_latest', vulnerabilities: 'static_findings_latest', usage: 'usage_reads_latest', trains: 'trains_latest', newest: 'car_events', probes: 'probe_runs_latest' });
  for (const [key, [view, sql]] of Object.entries(pairs)) {
    const [bq, lite] = typeof sql === 'string' ? [sql, sql] : [sql.bigquery, sql.sqlite];
    assert.doesNotMatch(bq, /unixepoch|date_tz/, key);
    assert.doesNotMatch(lite, /TIMESTAMP_SUB|CURRENT_TIMESTAMP|\bDATE\(/, key);
    assert.match(bq, /repo = '/, `${key}: scoped to the repository`);
    const files = [path.join('views', `${view}.sql`), path.join('schema', `${view.replace(/_latest$/, '')}.json`), path.join('schema', 'gate_runs.json'), path.join('schema', 'train_events.json')].map((f) => path.join(ROOT, 'quality', f)).filter((f) => fs.existsSync(f));
    const text = files.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
    for (const [, column] of bq.matchAll(/\bv\.(\w+)/g)) assert.ok(new RegExp(`\\b${column}\\b`).test(text), `${key}: BigQuery's ${view} has ${column}`);
  }
  assert.match(/** @type {any} */ (pairs.costs[1]).bigquery, /DATE\(v\.started_at, 'Europe\/Berlin'\)/);
  assert.match(/** @type {any} */ (pairs.reviewers[1]).bigquery, /v\.landed_at >= TIMESTAMP_SUB\(CURRENT_TIMESTAMP\(\), INTERVAL 30 DAY\)/);
  assert.equal(sent.length, 8);
});

