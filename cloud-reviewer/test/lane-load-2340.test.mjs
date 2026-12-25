import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { laneWorkers } from '../../train/lane-budget.mjs';
import { KIND, pushUnanswered, readProc, readPs, watchLanes, watchLines } from '../../train/lane-watch.mjs';

const NOW = new Date('2026-12-24T12:00:00Z');
const PREFIX = 'lane-load-wt-';
const LANES = { 1: 2340, 2: 2341 };
const BUDGET = laneWorkers({ lanes: Object.keys(LANES).length });
const IO = { mtime: () => null, prUpdated: () => null, logsAt: () => null, activity: () => ({ at: NOW.getTime(), unread: [] }) };
const COMMAND = 'node private-load-argument-2340.mjs';

function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lane-load-2340-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function linux(t, rows) {
  const dir = folder(t);
  fs.writeFileSync(path.join(dir, 'uptime'), '10000.00 0.00\n');
  for (const { pid, ppid, age, cpu, args, car } of rows) {
    const proc = path.join(dir, String(pid));
    fs.mkdirSync(proc);
    const fields = Array(22).fill('0');
    fields[0] = 'S';
    fields[1] = String(ppid);
    fields[11] = String(Math.round(cpu * 100 * 0.75));
    fields[12] = String(Math.round(cpu * 100 * 0.25));
    fields[19] = String((10000 - age) * 100);
    fs.writeFileSync(path.join(proc, 'stat'), `${pid} (a process with spaces) ${fields.join(' ')}\n`);
    fs.writeFileSync(path.join(proc, 'cmdline'), `${args.replaceAll(' ', '\0')}\0`);
    fs.symlinkSync(car ? path.join(dir, `${PREFIX}${car}`) : dir, path.join(proc, 'cwd'));
  }
  return readProc(dir);
}

function processes(t, cores = BUDGET + 1.25, age = 600) {
  return linux(t, [
    { pid: 100, ppid: 1, age: 3600, cpu: 1, args: 'claude', car: null },
    { pid: 310, ppid: 100, age, cpu: (cores - 0.5) * age, args: COMMAND, car: 2340 },
    { pid: 311, ppid: 310, age, cpu: 0.5 * age, args: 'node helper.mjs', car: 2340 },
    { pid: 410, ppid: 100, age: 600, cpu: BUDGET * 600, args: 'node healthy.mjs', car: 2341 },
  ]);
}

function inspect(t, procs, more = {}) {
  return watchLanes(2329, { lanes: LANES, now: NOW, dir: folder(t), root: 100, read: () => procs, io: IO, prefix: PREFIX, groups: () => [], ...more });
}

// protects: sustained aggregate CPU use above the lane budget escaping the watch or leaking command text (integration)
test('[2340-874ce6] Linux CPU ticks flag the over-budget car and its heaviest pid after five minutes', (t) => {
  const result = inspect(t, processes(t));
  const flags = result.flags.filter((flag) => flag.kind === "load past the lane's budget");
  assert.equal(flags.length, 1, JSON.stringify(result));
  assert.equal(KIND.load, "load past the lane's budget");
  assert.deepEqual([flags[0].pid, flags[0].car, flags[0].lane, flags[0].minutes], [310, 2340, '1', 10]);
  assert.match(flags[0].route, /(?:asks?|tell|stop)/i);
  assert.doesNotMatch(flags[0].route, /lane-stop\.mjs/, 'an unregistered process requires the lane to stop it');
  for (const text of [JSON.stringify(result), watchLines(result).join('\n')]) assert.ok(!text.includes(COMMAND));
});

// protects: an overloaded lane pushed before a second beat, or never pushed at all (integration)
test('[2340-874ce6] a load flag becomes actionable only when the next beat still sees it', (t) => {
  const { flags } = inspect(t, processes(t));
  assert.equal(flags.length, 1, 'the overloaded lane must first produce a flag');
  const dir = folder(t);
  const pushed = [];
  const options = { dir, push: (...args) => pushed.push(args) };
  assert.deepEqual(pushUnanswered(2329, flags, [], options), []);
  assert.equal(pushed.length, 0);
  assert.equal(pushUnanswered(2329, flags, flags, options).length, 1);
  assert.equal(pushed.length, 1);
  assert.deepEqual(pushed[0].slice(1), [2329, 2340]);
  assert.ok(!JSON.stringify(pushed).includes(COMMAND));
  assert.deepEqual(pushUnanswered(2329, flags, flags, options), []);
});

// protects: flagging the budget plus one boundary, young processes, or unreadable CPU time as load (integration)
test('[2340-874ce6] the load watch respects its budget, five-minute age boundary and absent CPU counters', (t) => {
  for (const [cores, age] of [[BUDGET, 600], [BUDGET + 1, 600], [BUDGET + 2, 299]]) {
    assert.deepEqual(inspect(t, processes(t, cores, age)).flags, [], `${cores} cores for ${age} seconds`);
  }
  const withoutCpu = processes(t).map(({ pid, ppid, seconds, args, cwd }) => ({ pid, ppid, seconds, args, cwd }));
  assert.deepEqual(inspect(t, withoutCpu).flags, []);
  const atFiveMinutes = inspect(t, processes(t, BUDGET + 1.25, 300));
  assert.equal(atFiveMinutes.flags.filter((f) => f.kind === "load past the lane's budget").length, 1);
});

// protects: macOS lanes having no cumulative CPU time in the watch's own ps reader (integration)
test('[2340-874ce6] macOS cumulative CPU time reaches the same load decision without changing command text', (t) => {
  const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  const calls = [];
  const procs = readPs((command, args) => {
    calls.push([command, args]);
    const hasTime = args.some((arg) => /(?:^|,)time=/.test(arg));
    return { status: 0, stdout: [
      `100 1 01:00:00 ${hasTime ? '0:01 ' : ''}claude`,
      `310 100 10:00 ${hasTime ? `${clock((BUDGET + 2) * 600)} ` : ''}${COMMAND}`,
    ].join('\n') + '\n' };
  }, () => [{ pid: 310, cwd: `/fixture/${PREFIX}2340` }]);
  const result = inspect(t, procs);
  assert.equal(result.flags.filter((f) => f.kind === "load past the lane's budget").length, 1, JSON.stringify({ calls, result }));
  assert.equal(procs.find((p) => p.pid === 310).args, COMMAND);
});
