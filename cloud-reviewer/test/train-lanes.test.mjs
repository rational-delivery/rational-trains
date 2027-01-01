import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { beat, heartbeatFile, lanesFile, nextLanes, parseLane, summary } from '../../train/heartbeat.mjs';
import { silence, watch } from '../../train/watchdog.mjs';
import { restCarsSaid } from '../../ci/test/fixtures/issue-gh.mjs';

const GATE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../train/gate.sh');
const QUIET = '0.10 0.10 0.10';

test('each running lane raises the gate reserve by 5%', () => {
  const run = (left, ...args) => spawnSync('bash', [GATE, '--train', '616', '--car', '615', ...args], { env: { ...process.env, GATE_LEFT_PCT: String(left), GATE_NO_BOARD: '1', GATE_LOADAVG: QUIET }, encoding: 'utf8' });
  assert.equal(run(12).status, 0);
  assert.equal(run(12, '--lanes-running', '1').status, 2);
  assert.match(run(12, '--lanes-running', '1').stdout, /<15% of the 5-hour window left, with 1 lane\(s\) running/);
  assert.equal(run(21, '--lanes-running', '2').status, 0);
  assert.equal(run(50, '--lanes-running', 'x').status, 64);
  assert.equal(spawnSync('bash', [GATE, '--train'], { encoding: 'utf8' }).status, 64);
});

test('the heartbeat counts the cars and keeps the lanes', () => {
  const statuses = { 600: 'Done', 613: 'In Progress', 606: 'Ready for Deployment', 612: 'Todo' };
  const lanes = nextLanes({ 1: 600 }, { 2: 613, 3: 606 }, statuses);
  assert.deepEqual(lanes, { 2: 613, 3: 606 });
  const s = summary(statuses, lanes);
  assert.deepEqual([s.done, s.total], [1, 4]);
  assert.equal(s.line, '1 of 4 done; in progress: #613 (lane 2), #606 (lane 3) ready');
  assert.equal(summary({ 1: 'Done' }, {}).line, '1 of 1 done; nothing in progress');
  assert.equal(summary({ 5: 'In Progress', 7: 'In Progress', 9: 'In Progress' }, { 0: 9, 1: 5 }).line, '0 of 3 done; in progress: #9 (lane 0), #5 (lane 1), #7', 'lane 0 first, no lane last (#635 review)');
});

test('a beat writes the heartbeat and the lanes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beat-'));
  try {
    const gh = () => restCarsSaid([600, 613]);
    const statusOf = { 600: 'Done', 613: 'In Progress' };
    let posted = 0;
    const s = await beat(616, { named: { 1: 613 }, post: true, gh, readStatusImpl: (n) => ({ status: statusOf[n] }), statusImpl: async () => posted++, dir, now: new Date('2026-10-08T22:00:00Z') });
    assert.equal(s.line, '1 of 2 done; in progress: #613 (lane 1)');
    assert.equal(posted, 1);
    const hb = JSON.parse(fs.readFileSync(heartbeatFile(616, dir), 'utf8'));
    assert.deepEqual([hb.at, hb.done, hb.total, hb.notifiedAt], ['2026-10-08T22:00:00.000Z', 1, 2, null]);
    assert.deepEqual(JSON.parse(fs.readFileSync(lanesFile(616, dir), 'utf8')), { 1: 613 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the watchdog reports a silence once, only with work in progress', () => {
  const at = '2026-10-08T22:00:00.000Z';
  const hb = { train: 616, at, inProgress: [{ car: 613 }], line: '3 of 9 done; in progress: #613', notifiedAt: null };
  assert.equal(silence(hb, { now: new Date('2026-10-08T22:20:00Z') }), null, 'not stale yet');
  assert.match(silence(hb, { now: new Date('2026-10-08T22:31:00Z') }).message, /no heartbeat from train #616's conductor for 31 min, while #613 is in progress.*Nothing was restarted/);
  assert.equal(silence({ ...hb, inProgress: [] }, { now: new Date('2026-10-08T23:31:00Z') }), null, 'nothing in progress: nothing to say');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'watch-'));
  try {
    fs.writeFileSync(path.join(dir, 'heartbeat-616.json'), JSON.stringify(hb));
    const sent = [];
    const notify = (train, message) => sent.push([train, message]) > 0;
    watch({ dir, now: new Date('2026-10-08T22:40:00Z'), notify });
    watch({ dir, now: new Date('2026-10-08T22:50:00Z'), notify });
    assert.equal(sent.length, 1, 'once per silence');
    fs.writeFileSync(path.join(dir, 'heartbeat-616.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(dir, 'heartbeat-616.json'), 'utf8')), at: '2026-10-08T23:00:00.000Z' }));
    watch({ dir, now: new Date('2026-10-08T23:40:00Z'), notify });
    assert.equal(sent.length, 2, 'a new silence after a new heartbeat');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a beat with the board unreadable still says the conductor is alive', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beat-'));
  try {
    const ok = { gh: () => restCarsSaid([613]), readStatusImpl: () => ({ status: 'In Progress' }), statusImpl: async () => {}, dir };
    await beat(616, { ...ok, named: { 1: 613 }, now: new Date('2026-10-08T22:00:00Z') });
    const blocked = () => {
      throw new Error('API rate limit exceeded\nmore');
    };
    const s = await beat(616, { ...ok, gh: blocked, post: true, statusImpl: async () => blocked(), now: new Date('2026-10-08T22:20:00Z') });
    assert.equal(s.line, '0 of 1 done; in progress: #613 (lane 1) (board unreadable) (status comment not refreshed: API rate limit exceeded)');
    const hb = JSON.parse(fs.readFileSync(heartbeatFile(616, dir), 'utf8'));
    assert.equal(hb.at, '2026-10-08T22:20:00.000Z');
    assert.deepEqual(hb.inProgress, [{ car: 613, status: 'In Progress', lane: '1', since: '2026-10-08T22:00:00.000Z' }]);
    assert.equal(hb.error, 'API rate limit exceeded');
    await beat(616, { ...ok, gh: blocked, named: { 2: 606 }, now: new Date('2026-10-08T22:40:00Z') });
    assert.deepEqual(JSON.parse(fs.readFileSync(lanesFile(616, dir), 'utf8')), { 1: 613, 2: 606 }, 'a lane named while the board is unreadable is kept');
    const third = JSON.parse(fs.readFileSync(heartbeatFile(616, dir), 'utf8'));
    assert.equal(third.line, '0 of 1 done; in progress: #613 (lane 1), #606 (lane 2) (board unreadable)', 'the marker is not stacked');
    assert.deepEqual(third.inProgress.map((p) => p.car), [613, 606]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a notice no channel delivered is tried again', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'watch-'));
  try {
    const file = path.join(dir, 'heartbeat-616.json');
    fs.writeFileSync(file, JSON.stringify({ train: 616, at: '2026-10-08T22:00:00.000Z', inProgress: [{ car: 613 }], line: 'x', notifiedAt: null }));
    let tries = 0;
    const down = () => (tries++, false);
    assert.equal(watch({ dir, now: new Date('2026-10-08T22:40:00Z'), notify: down })[0].delivered, false);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).notifiedAt, null, 'not remembered');
    watch({ dir, now: new Date('2026-10-08T22:50:00Z'), notify: down });
    assert.equal(tries, 2, 'tried again');
    const up = () => (tries++, true);
    assert.equal(watch({ dir, now: new Date('2026-10-08T23:00:00Z'), notify: up })[0].delivered, true);
    watch({ dir, now: new Date('2026-10-08T23:10:00Z'), notify: up });
    assert.equal(tries, 3, 'delivered once, then quiet');
    assert.equal(watch({ dir, now: new Date('2026-10-08T23:20:00Z'), dryRun: true, notify: up }).length, 0, 'a dry run after delivery: nothing to say');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a lane is read with or without the #', () => {
  assert.deepEqual(parseLane('1=613'), ['1', 613]);
  assert.deepEqual(parseLane('2=#606'), ['2', 606]);
  assert.equal(parseLane('x=613'), null);
  assert.equal(parseLane('1=abc'), null);
  assert.equal(parseLane('1'), null);
});

test('a beat written during the notice is kept', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'watch-'));
  try {
    const file = path.join(dir, 'heartbeat-616.json');
    fs.writeFileSync(file, JSON.stringify({ train: 616, at: '2026-10-08T22:00:00.000Z', inProgress: [{ car: 613 }], line: 'x', notifiedAt: null }));
    const newer = { train: 616, at: '2026-10-08T22:41:00.000Z', inProgress: [{ car: 613 }], line: 'y', notifiedAt: null };
    const notify = () => {
      fs.writeFileSync(file, JSON.stringify(newer));
      return true;
    };
    watch({ dir, now: new Date('2026-10-08T22:40:00Z'), notify });
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), newer);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a first unreadable beat keeps the lanes; the gate does not round up', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beat-'));
  try {
    const s = await beat(616, { gh: () => { throw new Error('HTTP 502'); }, named: { 1: 613 }, statusImpl: async () => {}, dir, now: new Date('2026-10-08T22:00:00Z') });
    assert.deepEqual(s.inProgress, [{ car: 613, status: 'In Progress', lane: '1' }]);
    assert.match(silence(JSON.parse(fs.readFileSync(heartbeatFile(616, dir), 'utf8')), { now: new Date('2026-10-08T22:40:00Z') }).message, /#613 is in progress/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const run = (left, ...args) => spawnSync('bash', [GATE, '--train', '616', '--car', '615', ...args], { env: { ...process.env, GATE_LEFT_PCT: String(left), GATE_NO_BOARD: '1', GATE_LOADAVG: QUIET }, encoding: 'utf8' });
  assert.equal(run('14.6', '--lanes-running', '1').status, 2);
  assert.equal(run('15.0', '--lanes-running', '1').status, 0);
  assert.equal(run('14.96', '--lanes-running', '1').status, 2, 'not rounded to 15.0 (#647 review)');
  assert.equal(run('9.95').status, 2);
});
