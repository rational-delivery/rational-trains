import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { config, runTick } from '../../train/dispatch.mjs';
import { journalStateOf, retireBeats } from '../../train/tick-reads.mjs';
import { healthOf, machineReads } from '../../train/status/health-view.mjs';
import { watch } from '../../train/watchdog.mjs';

const NOW = new Date('2026-12-05T12:00:00Z');
const minutesAgo = (m) => new Date(NOW.getTime() - m * 60_000).toISOString();
const STATES = { 7: 'arrived', 8: 'closed', 9: 'running', 10: 'arrived' };

/** A deployment's state folder with one beat per train, each "in progress" with car #27, `old` minutes ago. @param {Record<number, number>} beats */
function world(beats) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'heartbeat-retire-2102-'));
  const c = config({ HOME: home, DISPATCH_CHECKOUT: '/repo/primary', DISPATCH_SIGNAL: 'SIGNAL', DISPATCH_GH: 'GH', DISPATCH_TMUX: 'TMUX', DISPATCH_GATE: 'GATE', DISPATCH_PS: 'PS', DISPATCH_CRONTAB: 'CRONTAB', DISPATCH_START_CHECK_MS: '0' });
  fs.mkdirSync(c.beatDir, { recursive: true });
  for (const [n, old] of Object.entries(beats)) fs.writeFileSync(path.join(c.beatDir, `heartbeat-${n}.json`), JSON.stringify({ train: Number(n), at: minutesAgo(old), line: 'in progress: #27', inProgress: [{ car: 27 }], repo: 'example-org/example-product' }));
  const files = () => fs.readdirSync(c.beatDir).filter((f) => f.startsWith('heartbeat-')).sort();
  return { c, home, files, done: () => fs.rmSync(home, { recursive: true, force: true }) };
}

/** The tick on stand-ins, every command answered and recorded; `stateOf` the normalized state fixture. */
function ticked(w, { dry = false, stateOf = (n) => STATES[n] ?? null } = {}) {
  const calls = [];
  const run = (/** @type {string} */ cmd, /** @type {string[]} */ args) => {
    calls.push([cmd, ...args]);
    return cmd === 'SIGNAL' ? { status: 5, stdout: 'idle: no train is ready\n', stderr: '', error: null } : { status: 1, stdout: '', stderr: 'no server running', error: null };
  };
  const line = runTick({ c: w.c, run, now: NOW, dry, notify: () => true, sleep: () => {}, repo: () => ({ head: () => '0'.repeat(40), files: () => [], resolve: () => null, version: () => null }), stateOf }).line;
  return { line, calls };
}

// protects: [2101-4a4d30] a finished train's heartbeat kept as a live conductor's, or a running train's retired
test('[2101-4a4d30] the tick retires an arrived or closed train\'s beat older than 10 minutes, says so, and leaves the rest', () => {
  const w = world({ 7: 120, 8: 11, 9: 120, 10: 5, 11: 120, 12: 120 });
  try {
    const stateOf = (/** @type {number} */ n) => {
      if (n === 12) throw new Error('the journal could not be read: busy');
      return STATES[n] ?? null;
    };
    const { line, calls } = ticked(w, { stateOf });
    assert.deepEqual(w.files(), ['heartbeat-10.json', 'heartbeat-11.json', 'heartbeat-12.json', 'heartbeat-7.done.json', 'heartbeat-8.done.json', 'heartbeat-9.json']);
    assert.match(line, /RETIRED heartbeat-7\.json \(#7 is arrived, its last beat 120 min ago\)/);
    assert.match(line, /RETIRED heartbeat-8\.json \(#8 is closed, its last beat 11 min ago\)/);
    assert.match(line, /heartbeat-11\.json kept: the journal has no state of #11/);
    assert.match(line, /heartbeat-12\.json kept: #12's state could not be read \(the journal could not be read: busy\)/);
    assert.doesNotMatch(line, /heartbeat-(9|10)\b/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(w.c.beatDir, 'heartbeat-7.done.json'), 'utf8')).line, 'in progress: #27', 'the last beat stays readable');
    assert.deepEqual(calls.filter(([cmd]) => cmd === 'GH'), [], 'no tracker read');

    fs.writeFileSync(path.join(w.c.beatDir, 'heartbeat-7.json'), JSON.stringify({ train: 7, at: minutesAgo(30), inProgress: [] }));
    assert.match(ticked(w).line, /RETIRED heartbeat-7\.json/, 'a beat after arrival is retired again, over the older one');
    assert.equal(JSON.parse(fs.readFileSync(path.join(w.c.beatDir, 'heartbeat-7.done.json'), 'utf8')).at, minutesAgo(30));
  } finally {
    w.done();
  }
});

// protects: [2101-4a4d30] the journal-backed state ignoring the State line the station saw after the journal's move
test('[2101-4a4d30] the default state is the journal\'s move reconciled with the State line, read once a tick, none for no row', () => {
  const w = world({ 7: 120, 9: 120, 11: 120 });
  try {
    const asked = [];
    const read = (/** @type {string} */ sql) => {
      asked.push(sql);
      return [
        { kind: 'move', train_issue: '7', value: 'running', moved_at: '2026-12-05T10:00:00Z' },
        { kind: 'move', train_issue: 9, value: 'running', moved_at: '1.7964648E9' },
        { kind: 'line', train_issue: 7, value: 'running', moved_at: '2026-12-05T09:00:00Z' },
        { kind: 'line', train_issue: 7, value: 'arrived', moved_at: '2026-12-05T11:00:00Z' },
        { kind: 'line', train_issue: 9, value: 'arrived', moved_at: '2026-12-05T09:30:00Z' },
      ];
    };
    const stateOf = journalStateOf(w.c, { read });
    assert.deepEqual([stateOf(7), stateOf(9), stateOf(11)], ['arrived', 'running', null], 'a line seen after the move wins; one seen before it does not');
    assert.equal(asked.length, 1, 'one read for every beat');
    assert.match(asked[0], /trains_latest[\s\S]*UNION ALL[\s\S]*train_inputs/);
    assert.deepEqual(String(/train_issue IN \(([^)]*)\)/.exec(asked[0])?.[1]).split(', ').map(Number).sort((a, b) => a - b), [7, 9, 11]);
  } finally {
    w.done();
  }
});

// protects: [2101-4a4d30] the state's one query refused by the journal a machine without Google Cloud keeps
test('[2101-4a4d30] the state query runs on a SQLite journal: its move, the State line after it, and no row', async () => {
  const w = world({ 7: 120, 9: 120, 11: 120 });
  const was = { ...process.env };
  Object.assign(process.env, { HOME: w.home, RT_GCP_PROJECT: 'none', RT_QUALITY_OFF: '0' });
  try {
    const { record } = await import('../../quality/record.mjs');
    const { trainInputRow, trainStateRow } = await import('../../quality/journal.mjs');
    const moved = (/** @type {number} */ train) => trainStateRow({ train, state: 'running', source: 'fixture', recordedAt: '2026-12-05T10:00:00Z' });
    assert.equal((await record({ trains: [moved(7), moved(9)], train_inputs: [trainInputRow({ train: 7, input: 'state_line', value: 'arrived', saidAt: '2026-12-05T11:00:00Z' })] })).ok, true);
    const stateOf = journalStateOf(w.c);
    assert.deepEqual([stateOf(7), stateOf(9), stateOf(11)], ['arrived', 'running', null]);
  } finally {
    for (const name of Object.keys(process.env)) if (!(name in was)) delete process.env[name];
    Object.assign(process.env, was);
    w.done();
  }
});

// protects: [2101-cd5219] health red for days, or the watchdog pushing, about a conductor whose train has arrived
test('[2101-cd5219] once retired, health\'s conductor signal is quiet and the watchdog sends nothing for that train', () => {
  const w = world({ 7: 180 });
  const crontab = path.join(w.home, 'crontab');
  fs.writeFileSync(crontab, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const was = process.env.DISPATCH_CRONTAB;
  process.env.DISPATCH_CRONTAB = crontab;
  const off = { from: 'fixture', why: 'not read in this test' };
  const conductor = () => {
    const reads = machineReads({ stateDir: () => w.c.beatDir, beatDir: () => w.c.beatDir, log: () => path.join(w.home, 'none.log'), home: w.home, settings: () => ({ get: () => null }) });
    const h = healthOf({ ...reads, now: NOW, clock: null, versions: off, lastTick: null, journal: off, lastGood: null, reviewers: off, costs: off, nightly: off, usage: off, trains: off, newest: off, probes: off, rides: off, reserves: null, repo: null });
    return [h.checked.find((s) => s.signal === 'conductor')?.ok, h.findings.filter((f) => f.signal === 'conductor').length];
  };
  const sent = [];
  const watched = () => watch({ dir: w.c.beatDir, now: NOW, clock: null, alarm: () => null, notify: (train, text) => (sent.push([train, text]), true) });
  try {
    assert.deepEqual(conductor(), [false, 1], 'the stand-in is a silent conductor before');
    assert.equal(watched().length, 1);
    ticked(w);
    assert.deepEqual(conductor(), [true, 0]);
    sent.length = 0;
    assert.deepEqual([watched(), sent], [[], []]);
  } finally {
    if (was === undefined) delete process.env.DISPATCH_CRONTAB;
    else process.env.DISPATCH_CRONTAB = was;
    w.done();
  }
});

// protects: [2101-99b71f] a dry run renaming a heartbeat
test('[2101-99b71f] a dry run retires nothing and says it would', () => {
  const w = world({ 7: 120 });
  try {
    assert.match(ticked(w, { dry: true }).line, /would retire heartbeat-7\.json \(#7 is arrived, its last beat 120 min ago\)/);
    assert.deepEqual(w.files(), ['heartbeat-7.json']);
    assert.deepEqual(retireBeats(w.c, { dry: true, now: NOW, stateOf: () => 'closed' }), ['would retire heartbeat-7.json (#7 is closed, its last beat 120 min ago)']);
  } finally {
    w.done();
  }
});
