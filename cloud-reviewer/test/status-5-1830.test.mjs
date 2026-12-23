// Imported first: the made-up names and this file's own HOME, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { stateDir } from '../../lib/files.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { carFacts } from '../../train/status/car-facts.mjs';
import { healthOf, journalReads, snapshotReads } from '../../train/status/health-view.mjs';
import { statusTools } from '../../train/status/mcp-server.mjs';

const AT = '2026-11-30T10:00:00.000Z';
const at = (/** @type {string} */ hm) => `2026-11-30T${hm}:00.000Z`;

/** The status tools on a stand-in BigQuery journal whose every read of a view gives `rows[view]`. @param {Record<string, any[]>} rows */
function toolsOn(rows) {
  const viewOf = (/** @type {any} */ sql) => /`\{\{project\}\}\.\{\{dataset\}\}\.(\w+)`/.exec(String(sql))?.[1] ?? '?';
  const journal = {
    readStore: () => /** @type {const} */ ('bigquery'),
    writeStore: () => /** @type {const} */ ('bigquery'),
    readToken: () => 'token',
    freshness: (/** @type {any} */ { store }) => ({ store, synced_at: null, stale: false, why: null }),
    journalName: (/** @type {string} */ table) => table,
    readOnlyQuery: async (/** @type {any} */ sql) => rows[viewOf(sql)] ?? [],
  };
  return statusTools({ now: () => new Date(AT), journal: /** @type {any} */ (journal) });
}

// protects: car_events for one train listing the car's board events of another train it rode
test('[1830-46cd76] car_events with a train gives the board events of that ride of the car alone', async () => {
  const rows = {
    cars_latest: [
      { pr: 9841, train_issue: 9800, state: 'CLOSED', opened_at: at('07:20') },
      { pr: 9842, train_issue: 9900, state: 'OPEN', opened_at: at('09:20') },
    ],
    car_events_latest: [
      { event_id: 'a', stage: 'status_in_progress', ts: at('07:05'), detail: '#9830' },
      { event_id: 'b', stage: 'pr_opened', pr: 9841, ts: at('07:20') },
      { event_id: 'c', stage: 'status_ready', ts: at('07:40'), detail: '#9830' },
      { event_id: 'd', stage: 'status_in_progress', ts: at('09:05'), detail: '#9830' },
      { event_id: 'e', stage: 'pr_opened', pr: 9842, ts: at('09:20') },
      { event_id: 'f', stage: 'status_ready', ts: at('09:50'), detail: '#9830' },
    ],
    gate_runs_latest: [
      { train_issue: 9800, verdict: 'GO', recorded_at: at('07:00') },
      { train_issue: 9900, verdict: 'GO', recorded_at: at('09:00') },
    ],
  };
  const tools = await toolsOn(rows);
  const timeline = async (/** @type {number | undefined} */ train) => (/** @type {any} */ (await tools.call('car_events', { car: 9830, ...(train ? { train } : {}) }))).timeline.map((/** @type {any} */ e) => `${e.at.slice(11, 16)} ${e.stage}`);
  assert.deepEqual(await timeline(9900), ['09:00 gate', '09:05 status_in_progress', '09:20 pr_opened', '09:50 status_ready']);
  assert.deepEqual(await timeline(9800), ['07:00 gate', '07:05 status_in_progress', '07:20 pr_opened', '07:40 status_ready']);
  assert.equal((await timeline(undefined)).length, 8, 'no train: every ride');
});

// protects: the depot's answer dated by its refresh alone, a step done or a sheet closed since the tracker's last read unseen
test("[1830-49fe6e] the depot answer names the station's last read of the tracker beside the snapshot's own time", async () => {
  const tail = { state: 'open', read_at: at('07:00'), open: [{ rule: 'line', what: 'apply the migration' }], done: [], unread: [] };
  const status = { trains: [{ train: 950, state: 'arrived', version: '0.9.5', manual: tail }], waiting: [], sources: { inputs: { ok: true, read_at: at('08:00'), age_s: 6900, error: null } } };
  fs.mkdirSync(stateDir(), { recursive: true });
  fs.writeFileSync(path.join(stateDir(), 'snapshot.json'), JSON.stringify({ schema: 2, at: at('09:55'), status }));
  const tools = await toolsOn({});
  const got = /** @type {any} */ (await tools.call('depot', {}));
  assert.deepEqual([got.snapshot.age_s, got.tracker, got.trains[0].manual.read_at], [300, { read_at: at('08:00'), age_s: 7200, why: null }, at('07:00')]);
  fs.writeFileSync(path.join(stateDir(), 'snapshot.json'), JSON.stringify({ schema: 2, at: at('09:55'), status: { ...status, sources: undefined } }));
  assert.deepEqual((/** @type {any} */ (await tools.call('depot', {}))).tracker, { read_at: null, age_s: null, why: 'the snapshot names no read of the tracker' });
});

// protects: a car's developer model and effort shown null because its newest PR lacks them while an older one has them
test("[1830-89770b] a car's developer model and effort fall back to an older PR's where the newest lacks them", async () => {
  const pr = (/** @type {number} */ n, /** @type {Record<string, any>} */ o) => ({ pr: n, car_issue: 9830, train_issue: 9900, branch: 'fix/9830-x', opened_at: at(`0${n}:00`), ...o });
  const older = pr(7, { developer_model: 'claude-opus-5-5', developer_effort: 'high', developer_effort_turns: 3, set_developer_model: 'claude-opus-5-5', set_developer_effort: 'high' });
  const newest = pr(8, { developer_effort: 'xhigh' });
  const got = await carFacts({ askAll: async () => ({ journal: {}, rows: [[older, newest], [], []] }), train: 9900 });
  assert.deepEqual(got.cars[0].developer, { model: 'claude-opus-5-5', effort: 'xhigh', effort_from: 'transcript', executor: 'claude', turns: [], effort_turns: 3, set_model: 'claude-opus-5-5', set_effort: 'high' });
});

const OFF = { from: 'fixture', why: 'not read' };
/** Every source not read but those given. @param {Record<string, any>} o */
const signal = (o, /** @type {string} */ name) => {
  const h = healthOf({ now: new Date(AT), clock: null, health: OFF, versions: OFF, lastTick: null, beats: OFF, log: OFF, paused: OFF, journal: { from: 'fixture' }, pull: OFF, lastGood: null, reviewers: OFF, costs: OFF, nightly: OFF, usage: OFF, trains: OFF, newest: OFF, probes: OFF, rides: OFF, reserves: null, repo: null, ...o });
  return { findings: h.findings.filter((f) => f.signal === name), checked: h.checked.find((c) => c.signal === name) };
};

// protects: a day whose runs are partly unpriced read as a low total, a false jump over a median it pulled down
test('[1830-ed012c] the cost jump leaves out a day with an unpriced run: neither judged nor in a median', () => {
  const day = (/** @type {number} */ back) => new Date(Date.parse(AT) - back * 864e5).toISOString().slice(0, 10);
  const value = Array.from({ length: 20 }, (_, i) => ({ day: day(19 - i), cost_usd: i < 13 ? 10 : i < 19 ? 2 : 15, unpriced: i >= 13 && i < 19 ? 3 : 0 }));
  const got = signal({ costs: { from: 'test_runs_latest', value } }, 'test_cost');
  assert.deepEqual([got.findings, got.checked?.ok, got.checked?.revision], [[], true, 2]);
  assert.match(String(got.checked?.why), /6 day\(s\) with an unpriced run left out$/);
  const priced = value.map((d) => ({ ...d, unpriced: 0 }));
  assert.equal(signal({ costs: { from: 'test_runs_latest', value: priced } }, 'test_cost').findings.length, 1, 'the same days all priced: the jump is real');
});

// protects: a day's never-priced nightly coverage or dirty run, or a local run, leaving that day out of the cost jump (#1896 S1)
test('[1830-ed012c] on the journal, only a cloud run the price repair would price counts as unpriced: a nightly, a dirty or a local run does not', async () => {
  const now = Date.now();
  const ago = (/** @type {number} */ back) => new Date(now - back * 864e5 - 60_000).toISOString();
  const run = (/** @type {string} */ id, /** @type {number} */ back, /** @type {Record<string, any>} */ o) => ({ run_id: id, repo: REPO, recorded_at: ago(back), source: 'fixture', started_at: ago(back), verdict: 'PASSED', from_summary: true, ...o });
  const test_runs = Array.from({ length: 20 }, (_, i) => 19 - i).flatMap((back) => [
    run(`car-${back}`, back, { build_id: `b${back}`, cost_usd: back ? 10 : 25 }),
    run(`nightly-${back}`, back, { build_id: `n${back}`, label: 'coverage-daily', coverage_build: true }),
    run(`dirty-${back}`, back, { build_id: `d${back}`, dirty: true }),
    run(`local-${back}`, back, {}),
  ]);
  const fx = fixtureJournal({ rows: { test_runs: [...test_runs, run('lost', 3, { build_id: 'x3' })] } });
  try {
    const reads = await journalReads({ ask: async (view, sql) => ({ journal: { read: view }, rows: fx.query(sql) }), ride: async () => ({ rungs: [] }) });
    const days = /** @type {any[]} */ (reads.costs.value);
    assert.deepEqual([days.length, days.filter((d) => d.unpriced).map((d) => [d.day, d.unpriced])], [20, [[days[16].day, 1]]]);
    const got = signal({ ...reads, now: new Date(now) }, 'test_cost');
    assert.deepEqual(got.findings.map((f) => f.id), [`test_cost:${days[19].day}`], 'judged on its priced runs, every day with a nightly in it');
  } finally {
    fx.close();
  }
});

// protects: the usage signal quiet while the gate, holding more points for each running lane, holds every car
test('[1830-634acd] the usage signal tests the 5-hour reserve with the running lanes on it, as the gate does', () => {
  const usage = { from: 'usage_reads_latest', value: [{ account: 'main', usage_from: 'endpoint', reading_at: at('09:50'), recorded_at: at('09:50'), five_hour_left_pct: 15, five_hour_resets_at: at('12:00'), weekly_left_pct: 60, weekly_resets_at: '2026-12-03T00:00:00.000Z' }] };
  const reserves = { fiveHour: 10, weekly: 10 };
  const { gateReserve, lanes } = snapshotReads({ status: { machine: { reserves: { five_hour: 20, weekly: 10, lanes: 2 } } } }, 'snapshot.json', null);
  assert.deepEqual([gateReserve, lanes], [20, 2]);
  const held = signal({ usage, reserves, gateReserve, lanes }, 'usage');
  assert.deepEqual(held.findings.map((f) => [f.severity, f.what]), [['amber', `main's 5-hour window has 15.0% left, under its 20% reserve, until it resets at ${at('12:00')}: the gate holds every car`]]);
  assert.deepEqual([signal({ usage, reserves, lanes: 0 }, 'usage').findings, signal({ usage, reserves }, 'usage').checked?.ok], [[], true]);
});
