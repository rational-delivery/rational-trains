import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { MAX_SLEW, MIN_SLEEP_MS, chainReading, clockFile, hostGap, logSleep, readClock, readSleeps, sleepLog, sleepsDuring, sleptDuring, sleptText, slewOf } from '../../train/host-clock.mjs';
import { beat, heartbeatFile, hostSince } from '../../train/heartbeat.mjs';
import * as watchdog from '../../train/watchdog.mjs';
import { hostSleepNote, modelStats, renderCar, renderTrain, reviewTime, rideSleeps, totalsOf, findingsOf } from '../car-report.mjs';
import { carRide, carSections } from '../../quality/ride.mjs';
import { productRoot, systemPrefix } from '../../lib/system-root.mjs';
import { restCarsSaid } from '../../ci/test/fixtures/issue-gh.mjs';

const repoFile = (f) => fs.readFileSync(path.join(productRoot(), f), 'utf8');
const MIN = 60_000;
const BOOT = 'b4e9b49d-4ac2-4571-8c1c-f59330281f28';
const reading = (wallMin, ranMin, bootId = BOOT) => ({ wallMs: Date.parse('2026-10-13T03:44:01Z') + wallMin * MIN, monoMs: 600_000_000 + ranMin * MIN, bootId });
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), name));

test('the night of 2026-10-13: 55 minutes of sleep between two readings', () => {
  const g = hostGap(reading(0, 0), reading(69.1, 12.9), { slew: 0.1138 });
  assert.equal(g.restarted, false);
  assert.equal(Math.round(g.gapMs / MIN), 56);
  assert.equal(sleptText(g.sleptMs), 'about 55 min');
  assert.equal(sleptText(hostGap(reading(0, 0), reading(69.1, 12.9)).sleptMs), 'about 56 min');
});

test('a drifting clock and a stepped clock are not a sleep', () => {
  for (const ran of [15, 60, 600]) assert.equal(hostGap(reading(0, 0), reading(ran * 1.112, ran)).sleptMs, 0, `${ran} min awake at 11.2%`);
  // A 71-minute silence of an awake machine at the 9% measured here: 6 minutes of gap, no sleep.
  const awake = hostGap(reading(0, 0), reading(71, 71 / 1.09));
  assert.ok(awake.gapMs > 5 * MIN);
  assert.equal(awake.sleptMs, 0);
  assert.equal(hostGap(reading(0, 0), reading(16.9, 15)).sleptMs, 0);
  assert.equal(sleptText(hostGap(reading(0, 0), reading(20, 15)).sleptMs), 'about 5 min');
  assert.equal(MIN_SLEEP_MS, 120_000);
  assert.equal(MAX_SLEW, 0.12);
  assert.equal(hostGap(reading(0, 0), reading(10, 15)).sleptMs, 0);
});

test('readings that cannot be compared are nothing to say, and another boot is a restart', () => {
  assert.equal(hostGap(undefined, reading(1, 1)), null);
  assert.equal(hostGap({}, reading(1, 1)), null);
  assert.equal(hostGap({ wallMs: 'x', monoMs: 1 }, reading(1, 1)), null);
  assert.equal(hostGap(reading(10, 10), reading(0, 0)), null, 'the earlier reading is later');
  assert.equal(hostGap(reading(0, 50), reading(10, 40)), null, 'the monotonic clock went backwards in one boot');
  assert.equal(hostGap({ ...reading(0, 0), bootId: null }, reading(90, 5)), null, 'only one knows its boot');
  const other = hostGap(reading(0, 5000), reading(600, 2, 'another-boot'));
  assert.deepEqual([other.restarted, other.sleptMs, other.monoMs], [true, 0, null]);
  assert.equal(sleptText(hostGap({ ...reading(0, 0), bootId: null }, { ...reading(60, 5), bootId: null }).sleptMs), 'about 55 min');
});

test('the slew is measured over an awake interval, and kept through a sleep', () => {
  assert.equal(slewOf(hostGap(reading(0, 0), reading(15 * 1.0909, 15))), 0.0909);
  assert.equal(slewOf(hostGap(reading(0, 0), reading(15, 15))), 0);
  assert.equal(slewOf(hostGap(reading(0, 0), reading(69.1, 12.9)), 0.1138), 0.1138, 'a sleep: the rate before it');
  assert.equal(slewOf(hostGap(reading(0, 0), reading(2.2, 2)), 0.05), 0.05, 'too short an interval');
  assert.equal(slewOf(hostGap(reading(0, 0), reading(16.9, 15)), 0.05), 0.05, 'a step under the limit makes 12.7%: not a rate a kernel has');
  assert.equal(slewOf(null, 0.4), null, 'a rate no kernel has is not kept');
  assert.equal(slewOf(hostGap(reading(0, 0), reading(5, 5, 'another-boot')), 0.07), 0.07);
});

test('a reading is the wall clock, the monotonic clock and the boot', () => {
  assert.deepEqual(readClock({ wall: () => 1_791_892_000_203, mono: () => 687_048_857, boot: () => BOOT }), { wallMs: 1_791_892_000_203, monoMs: 687_048_857, bootId: BOOT });
  const real = readClock();
  assert.ok(Number.isInteger(real.wallMs) && Number.isFinite(real.monoMs) && real.monoMs >= 0);
  assert.match(repoFile(`${systemPrefix()}train/host-clock.mjs`), /mono = \(\) => Number\(process\.hrtime\.bigint\(\) \/ 1_000_000n\)/);
});

test("the watchdog's copy of the rule answers as host-clock.mjs does", () => {
  const cases = [
    [reading(0, 0), reading(69.1, 12.9), { slew: 0.1138 }],
    [reading(0, 0), reading(69.1, 12.9), {}],
    [reading(0, 0), reading(69.1, 12.9), { slew: 0.5 }],
    [reading(0, 0), reading(69.1, 12.9), { slew: -0.05 }],
    [reading(0, 0), reading(15 * 1.112, 15), {}],
    [reading(0, 0), reading(18.79, 15), {}],
    [reading(0, 0), reading(18.81, 15), {}],
    [reading(0, 0), reading(16.9, 15), {}],
    [reading(0, 0), reading(10, 15), {}],
    [reading(10, 10), reading(0, 0), {}],
    [reading(0, 50), reading(10, 40), {}],
    [reading(0, 0), reading(600, 2, 'another-boot'), {}],
    [{ ...reading(0, 0), bootId: null }, reading(90, 5), {}],
    [{ ...reading(0, 0), bootId: null }, { ...reading(60, 5), bootId: null }, {}],
    [undefined, reading(1, 1), {}],
    [{ wallMs: 1 }, reading(1, 1), {}],
  ];
  for (const [a, b, o] of cases) assert.deepEqual(watchdog.hostGap(a, b, o), hostGap(a, b, o), JSON.stringify([a, b, o]));
  // 15 minutes of running time: the limit is 2 min + 12% of it = 3.8 min of gap, and the two cases around it differ.
  assert.equal(hostGap(reading(0, 0), reading(18.79, 15)).sleptMs, 0);
  assert.ok(hostGap(reading(0, 0), reading(18.81, 15)).sleptMs > 0);
});

test('the watchdog still imports nothing from the repo but the schedule reader laid beside its copy (#2127)', () => {
  const imports = [...repoFile(`${systemPrefix()}train/watchdog.mjs`).matchAll(/^\s*import\s[^;]*?from\s+'([^']+)'/gm)].map((m) => m[1]);
  assert.ok(imports.length >= 5);
  assert.deepEqual(imports.filter((from) => !from.startsWith('node:')), []);
  assert.deepEqual([...repoFile(`${systemPrefix()}train/watchdog.mjs`).matchAll(/\bimport\(([^)]*)\)/g)].map((m) => m[1]), ["'./watch/schedule-line.mjs'"]);
});

const HB = { train: 849, at: '2026-10-13T03:44:01.000Z', line: '0 of 4 done; in progress: #822 (lane 1)', inProgress: [{ car: 822, status: 'In Progress', lane: '1' }], notifiedAt: null };

test('a heartbeat from before #893 is read as before', () => {
  const s = watchdog.silence(HB, { now: new Date('2026-10-13T04:55:01Z'), clock: reading(71, 13) });
  assert.equal(s.message, 'Watchdog: no heartbeat from train #849\'s conductor for 71 min, while #822 is in progress (last: "0 of 4 done; in progress: #822 (lane 1)"). Nothing was restarted. Check the session (Remote Control), or resume it from the train issue.');
  assert.equal(s.sleptMinutes, 0);
  assert.equal(watchdog.silence({ ...HB, clock: reading(0, 0) }, { now: new Date('2026-10-13T04:55:01Z') }).message, s.message);
  for (const clock of ['x', 7, [], { wallMs: null }, { wallMs: 1, monoMs: 'y' }]) assert.equal(watchdog.silence({ ...HB, clock }, { now: new Date('2026-10-13T04:55:01Z'), clock: reading(71, 13) }).message, s.message);
});

test('the watchdog says the host slept, and how long the machine ran', () => {
  const now = new Date('2026-10-13T04:55:01Z');
  // 71 minutes of silence, 67 of them the host's: the heartbeat was 4 minutes old when it froze.
  const slept = watchdog.silence({ ...HB, clock: { ...reading(0, 0), slew: 0.09 } }, { now, clock: reading(71, 4 / 1.09) });
  assert.equal(
    slept.message,
    'Watchdog: the host slept for about 67 min of the 71 min with no heartbeat from train #849\'s conductor: the laptop slept and the WSL2 VM froze with it (the wall clock moved on, the monotonic clock did not). The machine ran for 4 of those minutes, under the 30-minute limit, so the conductor may be alive and beat again by itself. #822 is in progress (last: "0 of 4 done; in progress: #822 (lane 1)"). Nothing was restarted. Check the session (Remote Control), or resume it from the train issue.',
  );
  assert.deepEqual([slept.minutes, slept.sleptMinutes], [71, 67]);
  // 126 minutes: silent for 71 while the machine ran, then 55 asleep. Both are said.
  const both = watchdog.silence({ ...HB, clock: { ...reading(0, 0), slew: 0.09 } }, { now: new Date('2026-10-13T05:50:01Z'), clock: reading(126, 71 / 1.09) });
  assert.match(both.message, /^Watchdog: the host slept for about 55 min of the 126 min with no heartbeat from train #849's conductor: .* The conductor was also silent for the 71 min the machine ran\. #822 is in progress .* Nothing was restarted\./);
  // 71 minutes awake on a clock that drifts 9%: six minutes of gap, and no sleep.
  assert.match(watchdog.silence({ ...HB, clock: { ...reading(0, 0), slew: 0.09 } }, { now, clock: reading(71, 71 / 1.09) }).message, /^Watchdog: no heartbeat from train #849's conductor for 71 min, while #822 is in progress/);
  const capped = watchdog.silence({ ...HB, clock: reading(0, 0) }, { now: new Date('2026-10-13T04:20:01Z'), clock: reading(90, 1) });
  assert.deepEqual([capped.minutes, capped.sleptMinutes], [36, 36]);
  const rebooted = watchdog.silence({ ...HB, clock: reading(0, 0) }, { now, clock: reading(71, -9000, 'another-boot') });
  assert.match(rebooted.message, /for 71 min, while #822 is in progress \(last: "[^"]+"\)\. The machine has booted again since that heartbeat \(its boot id changed\), so the monotonic clock says nothing about the time between\. Nothing was restarted\./);
  assert.equal(watchdog.silence({ ...HB, clock: reading(0, 0) }, { now: new Date('2026-10-13T04:00:01Z'), clock: reading(16, 1) }), null);
  assert.equal(watchdog.silence({ ...HB, inProgress: [], clock: reading(0, 0) }, { now, clock: reading(71, 4) }), null);
});

test('a watchdog run sends the sleep, once, and keeps the reading in the file', () => {
  const dir = tmp('watch-893-');
  try {
    const file = path.join(dir, 'heartbeat-849.json');
    fs.writeFileSync(file, JSON.stringify({ ...HB, clock: { ...reading(0, 0), slew: 0.09 } }));
    const sent = [];
    const notify = (train, message) => sent.push([train, message]) > 0;
    const first = watchdog.watch({ dir, now: new Date('2026-10-13T04:55:01Z'), clock: reading(71, 4 / 1.09), notify });
    assert.deepEqual([first.length, first[0].delivered, first[0].sleptMinutes], [1, true, 67]);
    watchdog.watch({ dir, now: new Date('2026-10-13T05:05:01Z'), clock: reading(81, 13), notify });
    assert.equal(sent.length, 1, 'once per silence');
    assert.match(sent[0][1], /the host slept for about 67 min of the 71 min/);
    const kept = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(kept.clock, { ...reading(0, 0), slew: 0.09 });
    assert.equal(kept.notifiedAt, '2026-10-13T04:55:01.000Z');
    fs.writeFileSync(file, JSON.stringify({ ...HB, clock: reading(0, 0) }));
    assert.match(watchdog.watch({ dir, now: new Date('2026-10-13T04:55:01Z'), clock: reading(71, 4), dryRun: true, notify })[0].message, /the host slept for about 67 min/);
    assert.equal(sent.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const BOARD = { gh: () => restCarsSaid([822]), readStatusImpl: () => ({ status: 'In Progress' }), statusImpl: async () => {} };

test('a beat keeps the clocks, and the beat after a sleep names it', async () => {
  const dir = tmp('beat-893-');
  try {
    const at = (min) => new Date(Date.parse('2026-10-13T03:44:01Z') + min * MIN);
    const first = await beat(849, { ...BOARD, dir, now: at(0), clock: reading(0, 0) });
    assert.equal(first.slept, undefined);
    assert.deepEqual(JSON.parse(fs.readFileSync(heartbeatFile(849, dir), 'utf8')).clock, { ...reading(0, 0), slew: null });
    assert.equal(fs.existsSync(sleepLog(dir)), false);
    assert.deepEqual(JSON.parse(fs.readFileSync(clockFile(dir), 'utf8')), { ...reading(0, 0), slew: null }, "the chain's first link");
    // A quarter-hour awake, the wall clock gaining 9.09%: no sleep, and the rate is kept.
    const awake = await beat(849, { ...BOARD, dir, now: at(16.4), clock: reading(15 * 1.0909, 15) });
    assert.equal(awake.slept, undefined);
    assert.equal(JSON.parse(fs.readFileSync(heartbeatFile(849, dir), 'utf8')).clock.slew, 0.0909);
    const after = await beat(849, { ...BOARD, dir, now: at(75.8), clock: reading(15 * 1.0909 + 4 * 1.0909 + 55, 19) });
    assert.deepEqual(after.slept, { from: at(16.4).toISOString(), to: at(75.8).toISOString(), sleptMs: 55 * MIN });
    assert.equal(after.line, '0 of 1 done; in progress: #822', 'the line the watchdog quotes does not carry the sleep');
    const hb = JSON.parse(fs.readFileSync(heartbeatFile(849, dir), 'utf8'));
    assert.deepEqual(hb.slept, after.slept);
    assert.equal(hb.clock.slew, 0.0909, 'the awake rate, kept through the sleep');
    assert.equal(hb.notifiedAt, null);
    const iso = (r) => new Date(r.wallMs).toISOString();
    assert.deepEqual(readSleeps(sleepLog(dir)), [{ from: iso(reading(15 * 1.0909, 15)), to: iso(reading(15 * 1.0909 + 4 * 1.0909 + 55, 19)), sleptMs: 55 * MIN, by: 'heartbeat', train: 849 }]);
    assert.deepEqual(JSON.parse(fs.readFileSync(clockFile(dir), 'utf8')), { ...reading(15 * 1.0909 + 4 * 1.0909 + 55, 19), slew: 0.0909 });
    const next = await beat(849, { ...BOARD, dir, now: at(91), clock: reading(15 * 1.0909 + 4 * 1.0909 + 55 + 15 * 1.0909, 34) });
    assert.equal(next.slept, undefined);
    assert.equal('slept' in JSON.parse(fs.readFileSync(heartbeatFile(849, dir), 'utf8')), false);
    assert.equal(readSleeps(sleepLog(dir)).length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a failed measurement never fails a beat', async () => {
  const dir = tmp('beat-893-');
  try {
    const now = new Date('2026-10-13T04:55:01Z');
    fs.writeFileSync(heartbeatFile(849, dir), JSON.stringify(HB));
    const s = await beat(849, { ...BOARD, dir, now, clock: reading(71, 13) });
    assert.equal(s.slept, undefined);
    assert.deepEqual(JSON.parse(fs.readFileSync(heartbeatFile(849, dir), 'utf8')).clock, { ...reading(71, 13), slew: null });
    for (const clock of [null, {}, { wallMs: Number.NaN, monoMs: 5 }, 'x']) {
      const t = await beat(849, { ...BOARD, dir, now, clock });
      assert.equal(t.line, '0 of 1 done; in progress: #822');
      const hb = JSON.parse(fs.readFileSync(heartbeatFile(849, dir), 'utf8'));
      assert.deepEqual([hb.at, 'clock' in hb, 'slept' in hb], ['2026-10-13T04:55:01.000Z', false, false]);
    }
    assert.deepEqual(JSON.parse(fs.readFileSync(clockFile(dir), 'utf8')), { ...reading(71, 13), slew: null });
    fs.writeFileSync(heartbeatFile(849, dir), JSON.stringify({ ...HB, clock: reading(0, 0) }));
    fs.writeFileSync(clockFile(dir), JSON.stringify(reading(0, 0)));
    fs.mkdirSync(sleepLog(dir));
    const t = await beat(849, { ...BOARD, dir, now, clock: reading(71, 4) });
    assert.equal(sleptText(t.slept.sleptMs), 'about 67 min');
    assert.equal(JSON.parse(fs.readFileSync(heartbeatFile(849, dir), 'utf8')).slept.sleptMs, t.slept.sleptMs);
    assert.deepEqual(JSON.parse(fs.readFileSync(clockFile(dir), 'utf8')), reading(0, 0));
    fs.rmdirSync(sleepLog(dir));
    fs.writeFileSync(heartbeatFile(849, dir), JSON.stringify({ ...HB, done: 0, total: 4, clock: reading(0, 0) }));
    const blind = await beat(849, { ...BOARD, gh: () => { throw new Error('API rate limit exceeded'); }, dir, now, clock: reading(72, 5) });
    assert.match(blind.line, /\(board unreadable\)$/);
    assert.equal(sleptText(blind.slept.sleptMs), 'about 67 min');
    assert.deepEqual(readSleeps(sleepLog(dir)).map((e) => [sleptText(e.sleptMs), e.train]), [['about 67 min', 849]]);
    fs.rmSync(clockFile(dir));
    fs.mkdirSync(clockFile(dir));
    fs.writeFileSync(heartbeatFile(849, dir), JSON.stringify({ ...HB, clock: reading(0, 0) }));
    const still = await beat(849, { ...BOARD, dir, now, clock: reading(71, 4) });
    assert.equal(still.line, '0 of 1 done; in progress: #822');
    assert.equal(sleptText(still.slept.sleptMs), 'about 67 min');
    assert.equal(JSON.parse(fs.readFileSync(heartbeatFile(849, dir), 'utf8')).at, '2026-10-13T04:55:01.000Z');
    assert.equal(chainReading(null, { dir }), null);
    assert.equal(chainReading({ wallMs: 1 }, { dir }), null);
    assert.deepEqual(hostSince({ at: 'x', clock: 'y' }, reading(1, 1)), { clock: { ...reading(1, 1), slew: null }, slept: null });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a run that spanned a sleep says so in its own record', () => {
  assert.deepEqual(sleptDuring(reading(0, 0), reading(60.8, 5)), { hostSleptSeconds: 3348 });
  assert.deepEqual(sleptDuring(reading(0, 0), reading(5.4, 5)), {});
  assert.deepEqual(sleptDuring(reading(0, 0), reading(25 * 1.112, 25)), {}, 'a 25-minute review on a clock at its limit of slew');
  for (const bad of [null, undefined, {}, 'x']) assert.deepEqual(sleptDuring(bad, reading(60, 5)), {});
  assert.deepEqual(sleptDuring(reading(0, 0), null), {});
  const source = repoFile(`${systemPrefix()}cloud-reviewer/claude-pr.mjs`);
  const [reads, calls, records] = [source.indexOf('const clock = readClock();'), source.indexOf('const local = await reviewReading('), source.indexOf('...sleptDuring(clock),')];
  assert.ok(reads > 0 && reads < calls && calls < records, 'the first reading before the model is called, the record after it');
});

const HEAD = 'abc1234def5678abc1234def5678abc1234def56';
const sonnet = { kind: 'claude-review', head: HEAD, gate: 'PASS', kept: [], dropped: [], stray: [], changedRead: 3, readable: 3, seconds: 3650, hostSleptSeconds: 3300, costUsd: 0.62, billing: 'subscription' };
const gemini = { head: HEAD, gate: 'PASS', kept: [], dropped: [], stray: [], changedRead: 5, diffFiles: 7, seconds: 554, costUsd: 0.97, refusedTools: [] };

test("the car report shows a review's lost time as the host's", () => {
  assert.equal(reviewTime({ seconds: 3650, hostSleptSeconds: 3300 }), '60 min 50 s (the host slept about 55 min of it)');
  assert.equal(reviewTime({ seconds: 240, hostSleptSeconds: null }), '4 min 0 s');
  assert.equal(reviewTime({ seconds: 240 }), '4 min 0 s');
  assert.equal(reviewTime(undefined), '–');
  assert.equal(modelStats(sonnet, [], 'Sonnet').hostSleptSeconds, 3300);
  assert.equal(modelStats(gemini, [], 'Gemini').hostSleptSeconds, null);
  assert.equal(modelStats(sonnet, [], 'Sonnet', 'reviewed 9999999').hostSleptSeconds, null, "a stale review's sleep is not this commit's");
  const body = renderCar({ pr: 890, head: HEAD, tests: null, sonnet, gemini, rows: findingsOf({ sonnet, gemini }), version: null });
  assert.match(body, /^\| time \| 60 min 50 s \(the host slept about 55 min of it\) \| 9 min 14 s \|$/m);
  const data = JSON.parse(body.match(/<!-- car-report-data (\{[\s\S]*?\}) -->/)[1]);
  assert.deepEqual([data.totals.sonnet.seconds, data.totals.sonnet.hostSleptSeconds, data.totals.gemini.hostSleptSeconds], [3650, 3300, 0]);
  const round1 = { head: 'f'.repeat(40), sonnet: { ...modelStats(sonnet, [], 'Sonnet') }, gemini: { ...modelStats(gemini, [], 'Gemini') } };
  const round2 = renderCar({ pr: 890, head: HEAD, tests: null, sonnet: { ...sonnet, seconds: 200, hostSleptSeconds: undefined }, gemini: null, rows: [], version: null, earlier: [round1] });
  assert.match(round2, /\| 60 min 50 s \(the host slept about 55 min of it\) \/ 9 min 14 s \|/);
  assert.match(round2, /\| 64 min 10 s \(the host slept about 55 min of it\) \/ 9 min 14 s \|/);
  assert.equal(totalsOf([round1]).sonnet.hostSleptSeconds, 3300);
  const car = (pr, totals) => ({ pr, tests: null, totals, findings: [] });
  const t = (seconds, hostSleptSeconds) => ({ ran: true, rounds: 1, kept: 0, real: 0, false: 0, design: 0, pending: 0, realCritical: 0, both: 0, seconds, hostSleptSeconds, costUsd: 0.5 });
  assert.match(renderTrain([car(1, { sonnet: t(3650, 3300), gemini: t(500, 0) }), car(2, { sonnet: t(350, undefined), gemini: t(100, undefined) })]), /^\| review time, summed \| 66 min 40 s \(the host slept about 55 min of it\) \| 10 min 0 s \|$/m);
});

const SLEEP = { from: '2026-10-13T03:44:01.000Z', to: '2026-10-13T04:55:01.000Z', sleptMs: 55 * MIN, by: 'heartbeat', train: 849 };
const EVENTS = [
  { event_id: '890:pr_opened', stage: 'pr_opened', ts: '2026-10-13T03:40:00.000Z' },
  { event_id: `890:review_start:sonnet:${HEAD}:t`, stage: 'review_start', reviewer: 'sonnet', head: HEAD, ts: '2026-10-13T03:53:11.000Z' },
  { event_id: `890:review_landed:sonnet:${HEAD}:t`, stage: 'review_landed', reviewer: 'sonnet', head: HEAD, ts: '2026-10-13T04:54:01.000Z', detail: 'PASS' },
];

test('the log of sleeps: read whatever is in it, one sleep counted once', () => {
  const dir = tmp('sleeps-893-');
  try {
    const file = sleepLog(dir);
    assert.equal(file, path.join(dir, 'host-sleeps.jsonl'));
    assert.deepEqual(readSleeps(file), [], 'no file');
    logSleep(SLEEP, file);
    fs.appendFileSync(file, '{"from":"2026-10-13T05:00:00.000Z","to":\n');
    fs.appendFileSync(file, `${JSON.stringify({ from: 'x', to: 'y', sleptMs: 5 })}\n${JSON.stringify({ ...SLEEP, sleptMs: 0 })}\n${JSON.stringify({ ...SLEEP, to: '2026-10-13T01:00:00.000Z' })}\nnull\n`);
    logSleep({ from: '2026-10-13T08:00:00.000Z', to: '2026-10-13T08:20:00.000Z', sleptMs: 6 * MIN }, path.join(dir, 'made', 'host-sleeps.jsonl'));
    assert.deepEqual(readSleeps(file), [SLEEP]);
    const ms = (iso) => Date.parse(iso);
    const later = { from: '2026-10-13T08:00:00.000Z', to: '2026-10-13T08:20:00.000Z', sleptMs: 6 * MIN };
    const closer = { ...SLEEP, to: '2026-10-13T04:54:00.000Z', train: 700 };
    assert.deepEqual(sleepsDuring([later, SLEEP, closer], ms('2026-10-13T03:00:00Z'), ms('2026-10-13T09:00:00Z')), [closer, later]);
    assert.deepEqual(sleepsDuring([closer, SLEEP], ms('2026-10-13T03:00:00Z'), ms('2026-10-13T09:00:00Z')), [closer]);
    const one = { from: '2026-10-13T12:00:00.000Z', to: '2026-10-13T12:20:00.000Z', sleptMs: 3 * MIN, train: 849 };
    const two = { from: '2026-10-13T12:10:00.000Z', to: '2026-10-13T12:30:00.000Z', sleptMs: 3 * MIN, train: 700 };
    assert.deepEqual(sleepsDuring([two, one], ms('2026-10-13T11:00:00Z'), ms('2026-10-13T13:00:00Z')), [one, two]);
    assert.deepEqual(sleepsDuring([SLEEP], ms('2026-10-13T04:50:00Z'), ms('2026-10-13T06:00:00Z')), [SLEEP]);
    assert.deepEqual(sleepsDuring([SLEEP], ms('2026-10-13T04:55:01Z'), ms('2026-10-13T06:00:00Z')), []);
    assert.deepEqual(sleepsDuring([SLEEP], ms('2026-10-13T01:00:00Z'), ms('2026-10-13T03:44:01Z')), []);
    assert.deepEqual(sleepsDuring([SLEEP], Number.NaN, ms('2026-10-13T06:00:00Z')), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the car report names the host's sleep above the ride and draws it in it", () => {
  const view = { commits: [{ committedDate: '2026-10-13T03:30:00Z' }] };
  const now = Date.parse('2026-10-13T05:10:00Z');
  const before = { from: '2026-10-12T22:00:00.000Z', to: '2026-10-12T22:30:00.000Z', sleptMs: 20 * MIN };
  const after = { from: '2026-10-13T08:00:00.000Z', to: '2026-10-13T08:20:00.000Z', sleptMs: 6 * MIN };
  assert.deepEqual(rideSleeps(EVENTS, view, { sleeps: [before, SLEEP, after], now }), [SLEEP]);
  assert.deepEqual(rideSleeps([], view, { sleeps: [before, SLEEP], now }), [SLEEP]);
  assert.deepEqual(rideSleeps([], { commits: [] }, { sleeps: [SLEEP], now }), []);
  const merged = [...EVENTS, { event_id: '890:merged', stage: 'merged', ts: '2026-10-13T05:20:00.000Z' }, { event_id: '890:preview', stage: 'preview_verified', ts: '2026-10-13T05:25:00.000Z' }];
  assert.deepEqual(rideSleeps(merged, view, { sleeps: [SLEEP, after], now: Date.parse('2026-10-14T09:00:00Z') }), [SLEEP]);
  assert.deepEqual(rideSleeps(EVENTS, view, { sleeps: 'x', now }), []);

  assert.equal(hostSleepNote([]), '');
  assert.equal(hostSleepNote(null), '');
  assert.equal(
    hostSleepNote([SLEEP]),
    "**The host slept during this ride:** about 55 min between 10-13 05:44 and 10-13 06:55 (Warsaw; each is known to lie between two heartbeats). The laptop slept and the WSL2 VM froze with it, so that time is the host's: no model was slow and no developer was stuck in it. No time shown here has it taken out: they are all by the wall clock.",
  );
  assert.match(hostSleepNote([SLEEP, after]), /^\*\*The host slept during this ride:\*\* about 61 min in all: about 55 min between 10-13 05:44 and 10-13 06:55; about 6 min between 10-13 10:00 and 10-13 10:20 \(Warsaw/);

  const rounds = [{ head: HEAD }];
  const plain = carRide(EVENTS, { rounds, now: '2026-10-13T05:10:00.000Z' });
  assert.equal(carRide(EVENTS, { rounds, now: '2026-10-13T05:10:00.000Z', sleeps: [] }), plain);
  assert.doesNotMatch(plain, /host/);
  const drawn = carRide(EVENTS, { rounds, now: '2026-10-13T05:10:00.000Z', sleeps: [SLEEP] });
  assert.equal(drawn, plain.replace(/\n```$/, '\n    section host\n    host asleep about 55 min :crit, 2026-10-13 05:44:01, 2026-10-13 06:55:01\n```'));
  assert.deepEqual(carSections(EVENTS, { rounds, sleeps: [SLEEP] }).map((s) => s.name), ['round 1 · abc1234', 'release', 'host']);
  assert.equal(carRide([], { sleeps: [SLEEP] }), '');
});

test("two trains' beats are links of one chain: each sleep is logged once, and none is lost", async () => {
  const dir = tmp('chain-893-');
  try {
    const t0 = Date.parse('2026-10-13T12:00:00Z');
    const at = (min) => new Date(t0 + min * MIN);
    const read = (wall, slept) => ({ wallMs: t0 + wall * MIN, monoMs: 900_000_000 + (wall - slept) * MIN, bootId: BOOT });
    const beatOf = (train, wall, slept) => beat(train, { ...BOARD, dir, now: at(wall), clock: read(wall, slept) });
    const said = async (train, wall, slept) => {
      const s = await beatOf(train, wall, slept);
      return s.slept ? sleptText(s.slept.sleptMs) : null;
    };
    // Conductor 1 (train 849) beats at 12:00 and 12:20; the host sleeps 5 minutes at 12:05.
    assert.equal(await said(849, 0, 0), null);
    // Conductor 2 (train 700) starts at 12:10: its first beat, with the first sleep already behind it.
    assert.equal(await said(700, 10, 5), null, 'a first beat has no beat before it to compare with');
    assert.equal(await said(849, 20, 5), 'about 5 min', "conductor 1's own line: since its own last beat");
    // Conductor 1 stops. The host sleeps 5 more minutes at 12:25; conductor 2 beats at 12:30.
    assert.equal(await said(700, 30, 10), 'about 5 min');
    const log = readSleeps(sleepLog(dir));
    const hm = (iso) => iso.slice(11, 16);
    assert.deepEqual(log.map((e) => [hm(e.from), hm(e.to), e.sleptMs / MIN, e.train]), [['12:00', '12:10', 5, 700], ['12:20', '12:30', 5, 700]]);
    assert.deepEqual(sleepsDuring(log, t0, t0 + 60 * MIN).map((e) => e.sleptMs / MIN), [5, 5]);
    assert.equal(await said(849, 40, 15), 'about 10 min', 'conductor 1 was silent from 12:20: its line holds both sleeps since');
    assert.equal(await said(700, 41, 15), 'about 5 min');
    assert.deepEqual(readSleeps(sleepLog(dir)).map((e) => [hm(e.from), hm(e.to), e.sleptMs / MIN, e.train]), [['12:00', '12:10', 5, 700], ['12:20', '12:30', 5, 700], ['12:30', '12:40', 5, 849]]);
    assert.deepEqual(JSON.parse(fs.readFileSync(clockFile(dir), 'utf8')), { ...read(41, 15), slew: 0 });
    assert.deepEqual(chainReading(read(60, 25), { dir, by: { by: 'heartbeat', train: 1 } }), { from: at(41).toISOString(), to: at(60).toISOString(), sleptMs: 10 * MIN, by: 'heartbeat', train: 1 });
    assert.equal(chainReading(read(75, 25), { dir }), null);
    assert.equal(chainReading({ ...read(600, 0), bootId: 'another-boot' }, { dir }), null);
    assert.equal(readSleeps(sleepLog(dir)).length, 4);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the chain only moves forward, and a beat reads the clocks when it writes', async () => {
  const dir = tmp('chain-893-');
  try {
    const t0 = Date.parse('2026-10-13T12:00:00Z');
    const at = (min) => new Date(t0 + min * MIN);
    const read = (wall, slept) => ({ wallMs: t0 + wall * MIN, monoMs: 900_000_000 + (wall - slept) * MIN, bootId: BOOT });
    const link = () => JSON.parse(fs.readFileSync(clockFile(dir), 'utf8'));
    chainReading(read(0, 0), { dir });
    // Beat A read its clocks at 12:01 and froze with the host. Beat B, after the wake, logs the sleep.
    assert.deepEqual(chainReading(read(60, 55), { dir, by: { train: 2 } }), { from: at(0).toISOString(), to: at(60).toISOString(), sleptMs: 55 * MIN, train: 2 });
    // A goes on and brings its reading of 12:01: older than the last link, so it is dropped.
    assert.equal(chainReading(read(1, 0), { dir, by: { train: 1 } }), null);
    assert.deepEqual(link(), { ...read(60, 55), slew: null }, 'the newer link stays');
    assert.equal(chainReading(read(75, 55), { dir }), null);
    assert.deepEqual(readSleeps(sleepLog(dir)).map((e) => [e.sleptMs / MIN, e.train]), [[55, 2]]);
    assert.deepEqual(link(), { ...read(75, 55), slew: 0 });
    // A reading of another boot is not an older one, even with its wall clock behind (set back at the
    // restart): its monotonic clock began again, and the chain goes on from it.
    const rebooted = { wallMs: t0 + 70 * MIN, monoMs: 5000, bootId: 'another-boot' };
    assert.equal(chainReading(rebooted, { dir }), null);
    assert.deepEqual(link(), { ...rebooted, slew: 0 });
    fs.writeFileSync(clockFile(dir), JSON.stringify({ ...read(75, 55), bootId: null }));
    assert.equal(chainReading({ wallMs: t0 + 90 * MIN, monoMs: 7000, bootId: null }, { dir }), null);
    assert.equal(link().monoMs, 7000);

    const order = [];
    const board = { ...BOARD, gh: () => (order.push('board'), restCarsSaid([822])) };
    const s = await beat(849, { ...board, dir, now: () => (order.push('now'), at(100)), clock: () => (order.push('clock'), { wallMs: t0 + 100 * MIN, monoMs: 607_000, bootId: null }) });
    assert.deepEqual(order, ['board', 'board', 'now', 'clock'], "the board and the cars' open PRs (#2157) are read before the clocks");
    assert.equal(s.line, '0 of 1 done; in progress: #822');
    const hb = JSON.parse(fs.readFileSync(heartbeatFile(849, dir), 'utf8'));
    assert.deepEqual([hb.at, hb.clock.wallMs], [at(100).toISOString(), t0 + 100 * MIN]);
    const blind = await beat(849, { ...BOARD, dir, now: () => { throw new Error('no time'); }, clock: () => { throw new Error('no clock'); } });
    assert.equal(blind.line, '0 of 1 done; in progress: #822');
    const after = JSON.parse(fs.readFileSync(heartbeatFile(849, dir), 'utf8'));
    assert.equal('clock' in after, false);
    assert.ok(Number.isFinite(Date.parse(after.at)));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the docs say the watchdog is a copy to update by hand, and what was declined', () => {
  const lanes = repoFile('docs/designs/train-lanes.md');
  assert.match(lanes, /the host slept for about 67 min of the 71 min/);
  assert.match(lanes, /host-sleeps\.jsonl/);
  assert.match(lanes, /host-clock\.json`/);
  assert.match(lanes, /install -D -m 644 rational-trains\/train\/watchdog\.mjs ~\/\.local\/lib\/rt-train\/watchdog\.mjs/);
  assert.match(lanes, /not live until/);
  assert.match(lanes, /declined by the owner on 2026-10-13: a battery or power condition\s+on the gate/);
  for (const f of ['train/host-clock.mjs', 'train/heartbeat.mjs', 'train/watchdog.mjs', 'train/gate.sh']) assert.doesNotMatch(repoFile(`${systemPrefix()}${f}`), /powercfg|power_supply|upower|BatteryStatus|powershell/i, f);
  assert.match(repoFile('docs/designs/train-dispatcher.md'), /host-clock\.mjs/);
});
