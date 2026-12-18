// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { CLOSED_FILE, closeLapse, closuresFromRows, closuresOf, findingKey, foldAction, MEMORY_FILE, memoryKeyed } from '../../train/finding-closes.mjs';
import { changesOf, memoryOf, tellHealth } from '../../train/health-told.mjs';
import { healthOf } from '../../train/status/health-view.mjs';

const OFF = { from: 'fixture', why: 'not read' };
const NOW = Date.parse('2026-12-13T18:00:00.000Z');
const RESET = '2026-12-14T22:00:00.427Z';
const KEY = 'usage:main:weekly:2026-12-14T22:00:00.000Z';
const LEGACY = (/** @type {string} */ ms) => `usage:main:weekly:2026-12-14T22:00:00.${ms}Z`;
const NEXT_WEEK = '2026-12-21T22:00:00.146Z';
const at = (/** @type {number} */ min) => new Date(NOW + min * 60_000).toISOString();
const RULES = { clearReads: 2, retellMs: 6 * 3600e3 };

/** One reading of main's windows, the weekly one under its reserve unless `left` says. @param {string} resets @param {number} min @param {number} [left] */
const reading = (resets, min, left = 4) => ({ account: 'main', usage_from: 'endpoint', reading_at: at(min), recorded_at: at(min), five_hour_left_pct: 60, five_hour_resets_at: at(min + 120), weekly_left_pct: left, weekly_resets_at: resets });

/** The health of these readings, newest first; closures and memory as the state folder holds them. @param {Record<string, any>[]} reads @param {{ now?: number, closures?: any, memory?: any }} [o] */
function health(reads, { now = NOW, closures = null, memory = null } = {}) {
  const read = (/** @type {any} */ value) => ({ from: 'state', value, why: null });
  return healthOf({ now: new Date(now), clock: null, health: OFF, versions: OFF, lastTick: null, beats: OFF, log: OFF, paused: OFF, journal: { from: 'fixture' }, pull: OFF, lastGood: null, reviewers: OFF, costs: OFF, nightly: OFF, usage: { from: 'usage_reads_latest', value: reads }, trains: OFF, newest: OFF, probes: OFF, rides: OFF, reserves: { fiveHour: 10, weekly: 10 }, repo: null, closures: read(closures), memory: read(memory) });
}
const usageOf = (/** @type {ReturnType<typeof health>} */ h) => h.findings.filter((f) => f.signal === 'usage');
const closeRow = (/** @type {Record<string, any>} */ over = {}) => ({ action_id: 'a1b2c3d4e5f6', action: 'close', finding_id: KEY, signal: 'usage', severity: 'red', occurrence: null, what: 'the weekly window', reason: 'known', sender: 'op-1', sender_login: null, acted_at: at(0), ...over });

// protects: [2415-71fa2b] a usage finding whose id moves with the reset's milliseconds, so no close of it holds past one read
test('[2415-71fa2b] reads of one window whose reset differs in milliseconds or seconds give one finding id and words; a real reset another', () => {
  const first = usageOf(health([reading(RESET, 0)]));
  const ms = usageOf(health([reading('2026-12-14T22:00:00.525Z', 5), reading(RESET, 0)]));
  const seconds = usageOf(health([reading('2026-12-14T22:00:03.100Z', 10), reading('2026-12-14T22:00:00.525Z', 5), reading(RESET, 0)]));
  assert.deepEqual([first, ms, seconds].map((f) => f.map((x) => [x.id, x.what])), Array(3).fill([[KEY, `main's weekly window has 4.0% left, under its 10% reserve, until it resets at ${RESET}: the gate holds every car`]]));
  const reset = usageOf(health([reading(NEXT_WEEK, 1800)], { now: NOW + 1800 * 60_000 }));
  assert.deepEqual(reset.map((f) => f.id), ['usage:main:weekly:2026-12-21T22:00:00.000Z']);
  assert.deepEqual([findingKey('usage:main:weekly:2026-12-14T21:56:00.000Z'), findingKey('deployment_health:abc:2026-12-14T22:00:00.427Z')], [KEY, 'deployment_health:abc:2026-12-14T22:00:00.427Z'], 'nearest 10 minutes; another signal as it is');
});

// protects: [2415-d98db9] a close of the usage finding undone by the next read, or held past the window's reset
test('[2415-d98db9] a close on the first read holds on the second, through the station memory too, and lapses once the window resets', () => {
  const told = changesOf(health([reading(RESET, 0)]), { told: {}, cleared: {}, observed_at: null }, { ...RULES, at: at(0) });
  const closures = closuresFromRows([closeRow({ occurrence: told.told[KEY].at, acted_at: at(1) })]);
  const second = health([reading('2026-12-14T22:00:00.525Z', 5), reading(RESET, 0)], { closures, memory: told });
  assert.deepEqual([usageOf(second), second.checked.find((c) => c.signal === 'usage')?.closed?.map((f) => f.id)], [[], [KEY]]);
  const again = changesOf(second, told, { ...RULES, at: at(5) });
  assert.equal(again.told[KEY].at, at(0), 'one occurrence across the jitter');
  const after = health([reading(NEXT_WEEK, 1800)], { now: NOW + 1800 * 60_000, closures, memory: again });
  assert.deepEqual(usageOf(after).map((f) => f.id), ['usage:main:weekly:2026-12-21T22:00:00.000Z'], 'the next window is not the one closed');
});

/** A state folder as 0.8.6 left it: the close and the memory under millisecond ids. */
function legacyFolder() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2415-'));
  const close = { finding_id: LEGACY('427'), signal: 'usage', severity: 'red', occurrence: at(-20), what: 'the weekly window', reason: 'known', by: 'op-1', login: null, at: at(-10), action_id: 'a1b2c3d4e5f6' };
  fs.writeFileSync(path.join(dir, CLOSED_FILE), JSON.stringify({ last: { [LEGACY('427')]: { action_id: 'a1b2c3d4e5f6', action: 'close', at: at(-10) } }, closed: { [LEGACY('427')]: close }, ended: {} }));
  const told = (/** @type {number} */ min) => ({ signal: 'usage', severity: 'red', what: 'the weekly window', train: null, link: null, at: at(min), revision: 2, misses: 0 });
  fs.writeFileSync(path.join(dir, MEMORY_FILE), JSON.stringify({ told: { [LEGACY('427')]: { ...told(-20), misses: 1 }, [LEGACY('525')]: told(-5) }, cleared: { [LEGACY('146')]: { revision: 2, at: at(-2) } }, observed_at: at(-1) }));
  return dir;
}
const file = (/** @type {string} */ dir, /** @type {string} */ name) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));

// protects: [2415-71a640] a close or memory from before the upgrade lost on the first read after it, or held through a recovery, a reopen or a new window
test('[2415-71a640] a close and memory under millisecond ids hold on the next jittered read, and reopen, recover, lapse and end as before', async () => {
  const dir = legacyFolder();
  const closes = closuresOf(dir);
  assert.deepEqual([Object.keys(closes?.closed ?? {}), closes?.closed[KEY].action_id, closes?.closed[KEY].at, closes?.closed[KEY].finding_id], [[KEY], 'a1b2c3d4e5f6', at(-10), LEGACY('427')], 'one key; the action, its time and its id kept');
  const memory = memoryOf(dir);
  assert.deepEqual([Object.keys(memory.told), memory.told[KEY].at, memory.cleared], [[KEY], at(-20), {}], "one told from the window's first; a clearing of its jitter dropped");
  const jittered = [reading('2026-12-14T22:00:00.608Z', 0), reading(LEGACY('525').split(':weekly:')[1], -5)];
  assert.deepEqual(usageOf(health(jittered, { closures: file(dir, CLOSED_FILE), memory: file(dir, MEMORY_FILE) })), [], 'the files as 0.8.6 left them hold it');

  /** @type {any[]} */
  const retired = [];
  const tick = (/** @type {any} */ h, /** @type {number} */ min) => tellHealth({ dir, health: async () => h, notice: () => true, now: () => new Date(NOW + min * 60_000), rules: () => RULES, retire: async (f) => retired.push(f) });
  await tick(health(jittered, { closures: file(dir, CLOSED_FILE), memory: file(dir, MEMORY_FILE) }), 0);
  assert.deepEqual([Object.keys(file(dir, MEMORY_FILE).told), retired], [[KEY], []], 'the memory rewritten under the key, nothing retired');
  assert.deepEqual(usageOf(health(jittered, { now: NOW + 60_000, closures: file(dir, CLOSED_FILE), memory: file(dir, MEMORY_FILE) })), [], 'held after the rewrite');

  const close = /** @type {any} */ (closes?.closed[KEY]);
  const [f] = usageOf(health(jittered));
  assert.match(String(closeLapse(f, close, memory, NOW + 8 * 24 * 3600e3)), /over 7 days/, 'the original close expires');
  assert.match(String(closeLapse(f, close, { told: { [KEY]: { at: at(30), follows: at(20) } }, cleared: {} }, NOW + 31 * 60_000)), /came back/, 'a return after a clearing since the close');
  const both = memoryKeyed({ told: { [LEGACY('427')]: { at: at(-20) }, [LEGACY('000')]: { at: at(-5) } }, cleared: {} });
  assert.equal(closeLapse(f, { ...close, finding_id: LEGACY('000'), occurrence: at(-5) }, both, NOW), null, 'a close under an old id already the key holds');
  assert.match(String(closeLapse(f, { ...close, finding_id: LEGACY('000'), occurrence: at(-30) }, both, NOW)), /came back/, 'one of an earlier occurrence does not');
  for (const id of [KEY, LEGACY('525')]) assert.deepEqual(foldAction(/** @type {any} */ (closes), { ...closeRow({ action: 'reopen', action_id: 'b1b2c3d4e5f6', finding_id: id, acted_at: at(1) }) }).closed, {}, `a reopen under ${id}`);
  const next = usageOf(health([reading(NEXT_WEEK, 1800)], { now: NOW + 1800 * 60_000, closures: file(dir, CLOSED_FILE), memory: file(dir, MEMORY_FILE) }));
  assert.equal(next.length, 1, 'a new window shows');

  const passed = health([reading('2026-12-14T22:00:00.700Z', 2, 50)]);
  await tick(passed, 2);
  await tick(passed, 3);
  assert.equal(retired.length, 1, 'two passes are a recovery');
  const [row] = retired[0].rows.finding_actions;
  assert.deepEqual([row.action, row.finding_id, row.ends], ['retire', LEGACY('427'), 'a1b2c3d4e5f6']);
  assert.match(String(closeLapse(f, close, memoryOf(dir), NOW + 4 * 60_000)), /recovered/);
  assert.deepEqual(foldAction(/** @type {any} */ (closes), row).closed, {}, 'its retirement ends the close');
});
