import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { journalStatuses, moveStatus, statusEvent, writtenStatuses } from '../../quality/statuses.mjs';
import { moveDone } from '../../quality/prod-verify.mjs';
import { trainBoard } from '../../quality/train-board.mjs';
import { BOARD } from '../../quality/board.mjs';
import { localStore, syncLeases, take } from '../../train/lease.mjs';

const TRAIN = 3100;
const T0 = Date.parse('2026-12-03T12:00:00Z');
const MIN = 60_000;
const clock = (ms) => () => ms;
const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const freshStore = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2107-leases-'));
  made.push(dir);
  return localStore({ file: path.join(dir, 'leases.db') });
};

const journal = (issue, moves) => {
  const rows = moves.map(([status, ts]) => statusEvent({ issue, status, ts, source: 'seed', car: true }));
  return {
    rows,
    recordImpl: async ({ car_events }) => (rows.push(...car_events), { ok: true }),
    read: () => rows.map((r) => ({ detail: r.detail, stage: r.stage, ts: r.ts })),
  };
};
const finished = (issue) => journal(issue, [['In Progress', '2026-12-03T09:00:00Z'], ['Ready for Deployment', '2026-12-03T10:00:00Z'], ['Done', '2026-12-03T11:00:00Z']]);

const FIELDS = [{ id: 'S', name: 'Status', options: [{ id: 'todo', name: 'Todo' }, { id: 'ip', name: 'In Progress' }, { id: 'rd', name: 'Ready for Deployment' }, { id: 'done', name: 'Done' }] }];
const board = (status) => {
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    const q = String(args.find((a) => String(a).startsWith('query=')) ?? '');
    if (q.includes('fieldValueByName')) return JSON.stringify({ data: { repository: { issue: { projectItems: { nodes: [{ id: 'item', project: { number: BOARD.number }, fieldValueByName: { name: status, updatedAt: '2026-12-03T11:00:00Z' } }] } } } } });
    if (args[0] === 'project' && args[1] === 'view') return 'P';
    if (args[0] === 'project' && args[1] === 'field-list') return JSON.stringify({ fields: FIELDS });
    return '{}';
  };
  return { gh, writes: () => calls.filter((a) => String(a.at(-1)).startsWith('query=mutation')) };
};

const PLAN = '## Cars\n\n| # | Issue | What |\n|---|---|---|\n| 1 | #3107 the fix | |\n';
const trainIssue = () => ({ data: { repository: { issue: { repository: { nameWithOwner: 'example-owner/example-repo' }, title: 'Autopilot train: reopen', body: PLAN, createdAt: '2026-12-03T08:00:00Z', subIssues: { nodes: [{ number: 3107, title: 'the fix', state: 'OPEN', repository: { nameWithOwner: 'example-owner/example-repo' } }] } } } } });

const withoutBoard = async (fn) => {
  const was = process.env.RT_BOARD_NUMBER;
  process.env.RT_BOARD_NUMBER = 'none';
  try {
    return await fn();
  } finally {
    if (was === undefined) delete process.env.RT_BOARD_NUMBER;
    else process.env.RT_BOARD_NUMBER = was;
  }
};

// protects: [2107-05e342] the gate's start on a Done car reads In Progress on the board, with a row that says reopened
test('[2107-05e342] on the board a Done car started again goes back to In Progress, recorded as reopened', async () => {
  const rows = [];
  const b = board('Done');
  const now = new Date('2026-12-03T12:00:00Z');
  const r = await moveStatus(3108, 'In Progress', { gh: b.gh, recordImpl: async ({ car_events }) => rows.push(...car_events), now, source: 'train-board', reopen: true, on: true });
  assert.deepEqual(r, { ok: true, moved: true, from: 'Done', to: 'In Progress' });
  assert.match(b.writes()[0].at(-1), /singleSelectOptionId: "ip"/);
  assert.deepEqual(rows.map((x) => [x.event_id, x.detail, x.source]), [
    ['#3108:status_done:observed:2026-12-03T11:00:00.000Z', '#3108', 'train-board'],
    ['#3108:status_in_progress:reopened:2026-12-03T12:00:00.000Z', '#3108', 'train-board'],
  ]);
  const ready = board('Ready for Deployment');
  assert.equal((await moveStatus(3108, 'In Progress', { gh: ready.gh, recordImpl: async () => {}, now, source: 't', reopen: true, on: true })).to, 'In Progress', 'Ready is reopened too');
  const done = board('Done');
  const elsewhere = await moveStatus(3108, 'Ready for Deployment', { gh: done.gh, recordImpl: async () => {}, now, source: 't', reopen: true, on: true });
  assert.deepEqual([elsewhere.moved, elsewhere.to, done.writes().length], [false, 'Done', 0], 'only In Progress is the target of a reopen');
});

// protects: [2107-05e342] [2107-e6989d] the journal-only start reopens the car, its fresh read says In Progress, and the beat renews its lane
test('[2107-05e342] [2107-e6989d] with no board, train-board --start reopens a Done car and the beat renews its lease', async () => {
  const car = finished(3107);
  const trainRows = journal(TRAIN, []);
  const now = new Date(T0);
  const moves = [];
  const moveImpl = (issue, status, opts) => {
    moves.push([issue, opts.reopen ?? false, opts.from ?? null]);
    const j = issue === TRAIN ? trainRows : car;
    return moveStatus(issue, status, { ...opts, recordImpl: j.recordImpl, read: j.read, now });
  };
  const r = await withoutBoard(() => trainBoard(TRAIN, { post: true, start: 3107, json: trainIssue, moveImpl }));
  assert.equal(r.board, 'off', r.error);
  assert.deepEqual(moves, [[3107, true, null], [TRAIN, false, ['Todo']]], "the train issue's own move stays from Todo");
  const reopened = car.rows.at(-1);
  assert.deepEqual([reopened.event_id, reopened.detail, reopened.source], ['#3107:status_in_progress:reopened:2026-12-03T12:00:00.000Z', '#3107', 'train-board']);
  const seen = journalStatuses([3107], { read: car.read }).get(3107);
  assert.equal(seen.status, 'In Progress');

  const store = freshStore();
  await take({ store, lane: '1', train: TRAIN, car: 3107, now: clock(T0) });
  const beat = await syncLeases({ store, train: TRAIN, statuses: { 3107: seen.status }, now: clock(T0 + 10 * MIN) });
  assert.deepEqual(beat.released, []);
  assert.match(beat.lines[0], /^lane 1: renewed for car #3107 until /);
});

// protects: [2107-e6989d] a Done car the gate did not start again still gives its lane back at the beat
test('[2107-e6989d] a Done car not started again is still released', async () => {
  const car = finished(3109);
  const seen = journalStatuses([3109], { read: car.read }).get(3109);
  assert.equal(seen.status, 'Done');
  const store = freshStore();
  await take({ store, lane: '2', train: TRAIN, car: 3109, now: clock(T0) });
  const beat = await syncLeases({ store, train: TRAIN, statuses: { 3109: seen.status }, now: clock(T0 + 10 * MIN) });
  assert.deepEqual(beat.lines, ['lane 2: released (car #3109 is Done)']);
});

// protects: [2107-c31f9d] without reopen a move never goes backwards, in the journal as on the board
test('[2107-c31f9d] moveStatus without reopen never moves a Done or Ready car back', async () => {
  const car = finished(3110);
  const now = new Date(T0);
  const r = await moveStatus(3110, 'In Progress', { recordImpl: car.recordImpl, read: car.read, now, source: 't', on: false });
  assert.deepEqual(r, { ok: true, moved: false, from: 'Done', to: 'Done' });
  assert.equal(car.rows.length, 3, 'no row written');
  const ready = board('Ready for Deployment');
  const back = await moveStatus(3111, 'In Progress', { gh: ready.gh, recordImpl: async () => {}, now, source: 't', on: true });
  assert.deepEqual([back.moved, back.to, ready.writes().length], [false, 'Ready for Deployment', 0]);
});

// protects: [2107-e6989d] a stale local copy's Done never gives back a reopened car's lane: the write store is read first, and an unread one keeps it
test('[2107-e6989d] the beat reads a Done car again in the write store before its lease goes', async () => {
  const car = finished(3112);
  const stale = journalStatuses([3112], { read: car.read }).get(3112).status;
  await moveStatus(3112, 'In Progress', { recordImpl: car.recordImpl, read: car.read, now: new Date(T0), source: 'train-board', reopen: true, on: false });
  const fresh = async (cars) => writtenStatuses(cars, { read: car.read });
  const store = freshStore();
  await take({ store, lane: '1', train: TRAIN, car: 3112, now: clock(T0) });
  const kept = await syncLeases({ store, train: TRAIN, statuses: { 3112: stale }, now: clock(T0 + 10 * MIN), fresh });
  assert.deepEqual([stale, kept.released.length], ['Done', 0]);
  assert.match(kept.lines[0], /^lane 1: renewed for car #3112 until /);
  const unread = await syncLeases({ store, train: TRAIN, statuses: { 3112: 'Done' }, now: clock(T0 + 20 * MIN), fresh: async () => { throw new Error('HTTP 503'); } });
  assert.match(unread.lines[0], /^lane 1: renewed for car #3112 until /, 'an unread write store keeps the lease');
  const done = await syncLeases({ store, train: TRAIN, statuses: { 3112: 'Done' }, now: clock(T0 + 30 * MIN), fresh: async () => ({ 3112: 'Done' }) });
  assert.deepEqual(done.lines, ['lane 1: released (car #3112 is Done)']);
});

// protects: [2107-e6989d] a verify run again for an earlier pass's merge moves nothing, so the reopened car keeps its Status and its lease
test("[2107-e6989d] an earlier pass's Done on record ends nothing; a first end still moves the car", async () => {
  const moves = [];
  const moveImpl = async (issue, status) => (moves.push([issue, status]), { ok: true, moved: true });
  const quiet = (fn) => async (...args) => {
    const was = console.log;
    console.log = () => {};
    try {
      return await fn(...args);
    } finally {
      console.log = was;
    }
  };
  const ids = [];
  const queryImpl = (rows) => async (sql, { params }) => (ids.push(params.id), rows);
  const o = { source: 'preview-verify', key: 'preview:abc1234', tokens: () => 'token', car: true, moveImpl, recordImpl: async () => ({ ok: true }) };
  assert.deepEqual(await moveDone(3113, { ...o, queryImpl: queryImpl([{ event_id: '#3113:status_done:preview:abc1234' }]) }), { earlier: true });
  assert.deepEqual([ids, moves], [['#3113:status_done:preview:abc1234'], []]);
  assert.deepEqual(await moveDone(3113, { ...o, key: 'preview:def5678', queryImpl: queryImpl([]) }), { earlier: false });
  assert.deepEqual(moves, [[3113, 'Done']]);
  const unread = await quiet(moveDone)(3113, { ...o, queryImpl: async () => { throw new Error('HTTP 503'); } });
  assert.deepEqual([unread, moves.length], [{ earlier: false }, 2], 'an unread journal moves as a first end');
});
