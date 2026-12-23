import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { FILE, SNAPSHOT_SQL, writeSnapshot } from '../../train/snapshot.mjs';
import { heartbeatFile, lanesFile } from '../../train/beat-file.mjs';

const FRESH = '2026-12-01T10:00:00.000Z';
const COPY = '2026-12-01T09:55:00.000Z';
const PULLED = '2026-12-01T10:05:00.000Z';
const at = (/** @type {number} */ minutes) => new Date(Date.parse(FRESH) + minutes * 60_000).toISOString();
const row = (/** @type {string} */ state) => [{ train_issue: '1900', state, state_at: '1764583200', kind: null, short_name: 'Sooner', version: '0.7.45' }];
const MOVED = row('running');
const OLD = row('ready');
const WRITE_STORE = { store: 'bigquery', synced_at: COPY, stale: false, why: 'read from BigQuery' };
const copyAt = (/** @type {string} */ synced) => ({ store: 'sqlite', synced_at: synced, stale: false, why: null });

/** @param {string} dir @param {{ by: 'dispatcher' | 'heartbeat' | 'reader', now: string, rows: (() => any[]) | any[] | null, sync: () => any, statusDown?: boolean, machine?: (o: any) => Promise<any> }} o */
const write = (dir, { by, now, rows, sync, statusDown = false, machine = async () => null }) =>
  writeSnapshot({
    dir,
    by,
    env: { RT_INBOX: 'folder:/nowhere/inbox' },
    now: () => new Date(now),
    warn: () => {},
    send: () => true,
    tell: false,
    behindImpl: () => null,
    writerImpl: () => ({ version: '0.7.45', sha: null }),
    versionsImpl: () => null,
    closeoutImpl: () => null,
    inboxImpl: async () => [],
    telemetryImpl: () => ({}),
    machineImpl: machine,
    freshnessImpl: sync,
    queryImpl: async (sql) => {
      if (sql === SNAPSHOT_SQL) {
        if (rows == null) throw new Error('query: 503');
        return typeof rows === 'function' ? rows() : rows;
      }
      if (statusDown) throw new Error('status: 503');
      return [];
    },
  });

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'snapshot-1914-'));
const read = (/** @type {string} */ dir) => JSON.parse(fs.readFileSync(path.join(dir, FILE), 'utf8'));
const stateOf = (/** @type {string} */ dir) => read(dir).trains.find((/** @type {any} */ t) => t.train === 1900)?.state;

// protects: a tick or beat reading a local copy pulled before a state move, rewriting the write store's snapshot back to the old state
test('[1914-c9e8a7] a snapshot read from the write store after a state move is not undone by later writes from an older local copy', async () => {
  const dir = tmp();
  await write(dir, { by: 'reader', now: FRESH, rows: MOVED, sync: () => WRITE_STORE });
  assert.equal(stateOf(dir), 'running');
  assert.deepEqual(read(dir).journal, { ok: true, read_at: FRESH, error: null, store: 'bigquery', synced_at: COPY });

  await write(dir, { by: 'dispatcher', now: at(4), rows: OLD, sync: () => copyAt(COPY) });
  assert.equal(stateOf(dir), 'running', "the tick's copy was synced before the move was read");
  assert.deepEqual(read(dir).journal, { ok: true, read_at: FRESH, error: null, store: 'bigquery', synced_at: COPY });
  await write(dir, { by: 'heartbeat', now: at(6), rows: OLD, sync: () => copyAt(COPY) });
  assert.deepEqual([read(dir).by, stateOf(dir)], ['heartbeat', 'running'], 'nor a beat on the same copy');

  await write(dir, { by: 'heartbeat', now: at(7), rows: MOVED, sync: () => copyAt(PULLED) });
  assert.deepEqual([stateOf(dir), read(dir).journal.read_at, read(dir).journal.store], ['running', at(7), 'sqlite'], 'a copy pulled after the move is read again');
});

// protects: a pull that lands while the trains are read lending their old rows its newer synced_at (the grill's G2)
test('[1914-c9e8a7] the copy advancing between the train query and the freshness sample does not let the older rows win', async () => {
  const dir = tmp();
  await write(dir, { by: 'reader', now: FRESH, rows: MOVED, sync: () => WRITE_STORE });
  let synced = COPY;
  const pulledWhileRead = () => ((synced = PULLED), OLD);
  await write(dir, { by: 'dispatcher', now: at(6), rows: pulledWhileRead, sync: () => copyAt(synced) });
  assert.equal(synced, PULLED);
  assert.equal(stateOf(dir), 'running');
  assert.deepEqual([read(dir).journal.read_at, read(dir).journal.store], [FRESH, 'bigquery']);
});

// protects: a carried running train shown with no lanes, heartbeat, conductor or lane reserve because this read's stale rows had it ready (PR #1918 S1, C1)
test('[1914-c9e8a7] a dispatcher write that carries the moved train keeps its lanes, heartbeat and machine facts', async () => {
  const dir = tmp();
  fs.writeFileSync(heartbeatFile(1900, dir), JSON.stringify({ train: 1900, at: FRESH, line: '0 of 2 done', done: 0, total: 2, inProgress: [{ car: 1911, status: 'In Progress', since: FRESH }] }));
  fs.writeFileSync(lanesFile(1900, dir), JSON.stringify({ 1: 1911 }));
  const machine = async (/** @type {any} */ o) => ({ windows: null, windows_why: null, reserves: { five_hour: 10, weekly: 10, lane: { claude: 5, codex: 2 } }, reserves_why: null, conductors: o.trains.map((/** @type {number} */ train) => ({ train })) });
  await write(dir, { by: 'reader', now: FRESH, rows: MOVED, sync: () => WRITE_STORE, machine });
  await write(dir, { by: 'dispatcher', now: at(4), rows: OLD, sync: () => copyAt(COPY), machine });
  const s = read(dir);
  assert.deepEqual([stateOf(dir), s.lanes], ['running', [{ train: 1900, lane: '1', car: 1911, status: 'In Progress', since: FRESH }]]);
  assert.deepEqual([s.status.trains[0].lanes.length, s.status.trains[0].heartbeat?.at], [1, FRESH]);
  assert.deepEqual([s.status.machine.conductors, s.status.machine.reserves.five_hour], [[{ train: 1900 }], 15]);
});

// protects: the guard reading the status query's provenance, which a failed status read leaves at an older copy's (the grill's G1)
test('[1914-c9e8a7] a write-store train read whose status query failed keeps its provenance, through an unread journal, against a later stale copy', async () => {
  const dir = tmp();
  await write(dir, { by: 'heartbeat', now: at(-10), rows: OLD, sync: () => copyAt(at(-12)) });
  await write(dir, { by: 'reader', now: FRESH, rows: MOVED, sync: () => WRITE_STORE, statusDown: true });
  const fresh = read(dir);
  assert.deepEqual([stateOf(dir), fresh.journal.store, fresh.status.sources.journal.store], ['running', 'bigquery', 'sqlite'], "the trains' read and the status's apart");

  await write(dir, { by: 'heartbeat', now: at(2), rows: null, sync: () => copyAt(COPY) });
  assert.deepEqual([stateOf(dir), read(dir).journal], ['running', { ok: false, read_at: FRESH, error: 'query: 503', store: 'bigquery', synced_at: COPY }], 'retained trains keep where they were read');

  await write(dir, { by: 'dispatcher', now: at(4), rows: OLD, sync: () => copyAt(COPY) });
  assert.equal(stateOf(dir), 'running');
});
