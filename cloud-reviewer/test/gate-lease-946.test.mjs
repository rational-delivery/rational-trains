import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { FAKE } from '../../lib/test-names.mjs';
import { breakLease, carEndLeases, describe, expired, gcsStore, heartbeatLeases, leaseEventRow, leases, main as leaseMain, objectName, parseLease, release, releaseCar, renew, storeBase, syncLeases, take, TTL_MIN, ttlMsOf } from '../../train/lease.mjs';
import { gateRunRow, keepWait, main as rowMain, usageFrom, waitedSeconds, writeGateRun } from '../../train/gate-row.mjs';
import { beat } from '../../train/heartbeat.mjs';
import { runGate } from '../../train/signal.mjs';
import { ID_OF, writersColumns } from '../../quality/journal.mjs';
import { gateSql } from '../../quality/journal-check.mjs';
import { VIEWS } from '../../quality/journal-install.mjs';
import { START_GENERATION, startFakeGcs } from './fake-gcs.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { OLD_MACHINE_NAMES } from '../../lib/settings.mjs';
import { restCarsSaid } from '../../ci/test/fixtures/issue-gh.mjs';

const root = productRoot();
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const GATE = path.join(systemRoot(), 'train/gate.sh');
const TRAP = path.join(systemRoot(), 'cloud-reviewer/test/bq-trap.mjs');
const BUCKET = `${FAKE.project}-train-locks`;
const MIN = 60_000;
const T0 = Date.parse('2026-10-15T12:00:00Z');
const clock = (ms) => () => ms;

async function withStore(fn, mode = 'ok') {
  const fake = await startFakeGcs({ bucket: BUCKET, mode });
  try {
    return await fn({ fake, store: gcsStore({ bucket: BUCKET, base: fake.url }) });
  } finally {
    fake.close();
  }
}

test('the primitive: create-if-absent, compare-and-swap on the generation, as strings', async () => {
  await withStore(async ({ store }) => {
    const name = objectName('1');
    const first = await store.create(name, '{"a":1}');
    assert.equal(first.ok, true);
    assert.equal(typeof first.generation, 'string');
    assert.ok(BigInt(first.generation) > BigInt(START_GENERATION), 'past 2^53');
    assert.notEqual(String(Number(first.generation)), first.generation, 'a number would have rounded it');
    assert.deepEqual(await store.create(name, '{"b":2}'), { ok: false, status: 412 }, 'a second claimant is refused');
    assert.equal((await store.read(name)).body, '{"a":1}', 'and overwrote nothing');
    const renewed = await store.replace(name, '{"a":2}', first.generation);
    assert.equal(renewed.ok, true);
    assert.deepEqual(await store.replace(name, '{"a":3}', first.generation), { ok: false, status: 412 }, 'a stale renewal is refused');
    assert.deepEqual(await store.remove(name, first.generation), { ok: false, status: 412 }, 'and so is a stale release');
    assert.deepEqual(await store.remove(name, renewed.generation), { ok: true, status: 204 });
    assert.equal(await store.read(name), null);
    assert.deepEqual(await store.list('lanes/'), []);
  });
});

test('the lease: one winner of a race, the rest told who holds it, the holder re-enters', async () => {
  await withStore(async ({ store }) => {
    const cars = [947, 948, 949, 950, 951, 952];
    const results = await Promise.all(cars.map((car) => take({ store, lane: '1', train: 940, car, now: clock(T0) })));
    const won = results.filter((r) => r.outcome === 'taken');
    assert.equal(won.length, 1, JSON.stringify(results.map((r) => r.outcome)));
    const winner = won[0].lease;
    for (const r of results.filter((x) => x !== won[0])) {
      assert.equal(r.outcome, 'held');
      assert.equal(r.lease.car, winner.car);
      assert.equal(r.lease.expires_at, new Date(T0 + TTL_MIN * MIN).toISOString());
    }
    assert.match(describe(winner, T0 + 26 * MIN), new RegExp(`^car #${winner.car} of train #940 until 2026-10-15 13:00 UTC \\(in 34 min\\), taken 2026-10-15 12:00 UTC by `));
    const again = await take({ store, lane: '1', train: 940, car: winner.car, now: clock(T0 + 10 * MIN) });
    assert.equal(again.outcome, 'renewed');
    assert.equal(again.lease.lease_id, winner.lease_id, 'the same lease');
    assert.equal(again.lease.taken_at, winner.taken_at);
    assert.equal(again.lease.expires_at, new Date(T0 + 70 * MIN).toISOString());
    const other = await take({ store, lane: '2', train: 940, car: 999, now: clock(T0) });
    assert.equal(other.outcome, 'taken', 'another lane is another lease');
    assert.deepEqual((await leases({ store })).map((l) => [l.lane, l.lease.car]).sort(), [['1', winner.car], ['2', 999]]);
  });
});

test('expiry: taken over once, by one reclaimer, and the old holder cannot free it', async () => {
  await withStore(async ({ store, fake }) => {
    await take({ store, lane: '1', train: 940, car: 947, now: clock(T0) });
    const early = await take({ store, lane: '1', train: 940, car: 948, now: clock(T0 + 59 * MIN) });
    assert.equal(early.outcome, 'held');
    const late = await Promise.all([948, 949, 950].map((car) => take({ store, lane: '1', train: 940, car, now: clock(T0 + 61 * MIN) })));
    const over = late.filter((r) => r.outcome === 'taken_over');
    assert.equal(over.length, 1, JSON.stringify(late.map((r) => r.outcome)));
    assert.equal(over[0].previous.car, 947);
    assert.ok(late.filter((r) => r !== over[0]).every((r) => r.outcome === 'held' && r.lease.car === over[0].lease.car));
    const stale = await release({ store, lane: '1', train: 940, car: 947 });
    assert.equal(stale.outcome, 'not_ours');
    assert.equal((await leases({ store }))[0].lease.car, over[0].lease.car, 'the new holder keeps the lane');
    assert.equal((await renew({ store, lane: '1', train: 940, car: 947, now: clock(T0 + 62 * MIN) })).outcome, 'not_ours', 'nor can it renew');

    await fake.seed(objectName('3'), 'not a lease');
    assert.equal(parseLease('not a lease'), null);
    assert.equal(expired(null, T0), true);
    const garbage = await take({ store, lane: '3', train: 940, car: 951, now: clock(T0) });
    assert.equal(garbage.outcome, 'taken_over');
  });
});

test("[1823-e90aaa] the heartbeat's admission writes a lease_expired row for each expired lease it deletes, as the gate's does", async () => {
  await withStore(async ({ store }) => {
    await take({ store, lane: '1', train: 940, car: 945, now: clock(T0) });
    await take({ store, lane: '2', train: 940, car: 946, now: clock(T0) });
    const written = [];
    const lines = await heartbeatLeases({ store, train: 940, statuses: { 945: 'In Progress', 946: 'Done' }, now: clock(T0 + 90 * MIN), cap: async () => 2, write: async (rows) => (written.push(...rows), { ok: true }) });
    assert.deepEqual(lines, ['lane 1: renewed for car #945 until 2026-10-15 14:30 UTC', "lane 2: car #946 is Done, and its lease was gone"]);
    assert.deepEqual(written.map((r) => [r.stage, r.car_issue, r.lane, r.train_issue, r.detail, r.source]), [['lease_expired', 946, '2', 940, "left out of train #940's count by car #945", 'heartbeat']]);
  });
});

test('a killed conductor: its lane is free within the TTL of its last beat, by nobody', async () => {
  await withStore(async ({ store }) => {
    await take({ store, lane: '2', train: 940, car: 947, now: clock(T0) });
    for (const at of [20, 40]) {
      const r = await syncLeases({ store, train: 940, statuses: { 947: 'In Progress' }, now: clock(T0 + at * MIN) });
      assert.deepEqual(r.lines, [`lane 2: renewed for car #947 until ${new Date(T0 + (at + 60) * MIN).toISOString().slice(0, 16).replace('T', ' ')} UTC`]);
    }
    assert.equal((await take({ store, lane: '2', train: 940, car: 948, now: clock(T0 + 99 * MIN) })).outcome, 'held', 'alive until +100');
    const after = await take({ store, lane: '2', train: 940, car: 948, now: clock(T0 + 101 * MIN) });
    assert.deepEqual([after.outcome, after.previous.car], ['taken_over', 947]);
  });
});

test('renew, release, break: the heartbeat, the car\'s end and a person', async () => {
  await withStore(async ({ store }) => {
    await take({ store, lane: '1', train: 940, car: 945, now: clock(T0) });
    await take({ store, lane: '2', train: 940, car: 946, now: clock(T0) });
    await take({ store, lane: '3', train: 970, car: 871, now: clock(T0) });
    const blind = await syncLeases({ store, train: 940, statuses: null, now: clock(T0 + 5 * MIN) });
    assert.equal(blind.released.length, 0, 'the board unreadable: nothing released');
    assert.equal(blind.lines.length, 2);
    const written = [];
    const lines = await heartbeatLeases({ store, train: 940, statuses: { 945: 'Done', 946: 'In Progress' }, now: clock(T0 + 10 * MIN), write: async (rows) => (written.push(...rows), { ok: true }) });
    assert.deepEqual(lines, ['lane 1: released (car #945 is Done)', 'lane 2: renewed for car #946 until 2026-10-15 13:10 UTC']);
    assert.deepEqual(written.map((r) => [r.stage, r.car_issue, r.lane, r.train_issue]), [['lease_released', 945, '1', 940]]);
    const all = await leases({ store });
    assert.deepEqual(all.map((l) => [l.lane, l.lease.car, l.lease.expires_at]), [['2', 946, '2026-10-15T13:10:00.000Z'], ['3', 871, '2026-10-15T13:00:00.000Z']], "train #970's lease untouched");

    const ended = [];
    assert.deepEqual(await carEndLeases({ store, train: 940, car: 946, write: async (rows) => (ended.push(...rows), { ok: true }) }), ["lane 2: released at car #946's end"]);
    assert.deepEqual(ended.map((r) => [r.stage, r.car_issue]), [['lease_released', 946]]);
    assert.deepEqual(await carEndLeases({ store, train: null, car: 946 }), [], 'no train known: nothing');
    assert.deepEqual(await releaseCar({ store, train: 940, car: 946 }), [], 'nothing left to release');

    const shown = (await leases({ store }))[0];
    assert.equal((await breakLease({ store, lane: '3', generation: '1' })).outcome, 'changed', 'not the generation shown: nothing broken');
    assert.equal((await breakLease({ store, lane: '3', generation: shown.generation })).outcome, 'broken');
    assert.equal((await breakLease({ store, lane: '3' })).outcome, 'gone');
    assert.deepEqual(await leases({ store }), []);
  });
});

test('the CLI and the store\'s address', async () => {
  assert.equal(storeBase({ GATE_LEASE_URL: 'http://127.0.0.1:9/' }), 'http://127.0.0.1:9');
  assert.equal(storeBase({ GATE_LEASE_URL: 'https://example.com' }), 'https://storage.googleapis.com');
  assert.equal(storeBase({}), 'https://storage.googleapis.com');
  for (const f of ['train/lease.mjs', 'train/gate.sh', 'train/gate-row.mjs', 'train/heartbeat.mjs']) assert.doesNotMatch(read(`${systemPrefix()}${f}`), /\b[a-z][a-z0-9-]{4,}-train-locks\b/, `${f}: no bucket written in`);
  assert.match(read(`${systemPrefix()}train/lease.mjs`), /bucket = config\(\)\.locksBucket/);
  await withStore(async ({ store, fake }) => {
    const out = [];
    const write = process.stdout.write;
    const werr = process.stderr.write;
    process.stdout.write = (s) => (out.push(String(s)), true);
    process.stderr.write = () => true;
    let codes;
    try {
      codes = [
        await leaseMain(['take', '--lane', '1', '--train', '940', '--car', '947'], { store, now: clock(T0) }),
        await leaseMain(['take', '--lane', '1', '--train', '940', '--car', '948'], { store, now: clock(T0 + 26 * MIN) }),
        await leaseMain(['show'], { store, now: clock(T0 + 26 * MIN) }),
        await leaseMain(['take', '--lane', '1 2', '--train', '940', '--car', '948'], { store }),
        await leaseMain(['break', '--lane', '1', '--generation', '12x'], { store }),
        await leaseMain(['release', '--train', '940', '--car', '947'], { store }),
      ];
    } finally {
      process.stdout.write = write;
      process.stderr.write = werr;
    }
    assert.deepEqual(codes, [0, 2, 0, 64, 64, 0]);
    const text = out.join('');
    assert.match(text, /^lease: lane 1 taken for car #947 of train #940 until 2026-10-15 13:00 UTC \(generation \d+\)$/m);
    assert.match(text, /^lease: lane 1 is held by car #947 of train #940 until 2026-10-15 13:00 UTC \(in 34 min\), taken 2026-10-15 12:00 UTC by .+$/m);
    assert.match(text, /^lease: lane 1: car #947 of train #940 until .+ \(generation \d+\)$/m);
    assert.match(text, /^lease: lane 1: released \(car #947\)$/m);
    assert.ok((await fake.state()).log.every((l) => l.endsWith(' Bearer stand-in')), 'no real token to a stand-in');
  });
  await withStore(async ({ store }) => {
    await assert.rejects(take({ store, lane: '1', train: 940, car: 947 }), /HTTP 503/);
    const write = process.stdout.write;
    process.stdout.write = () => true;
    try {
      assert.equal(await leaseMain(['take', '--lane', '1', '--train', '940', '--car', '947'], { store }), 1);
    } finally {
      process.stdout.write = write;
    }
  }, 'fail');
});

function standIns(extra = []) {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-946-'));
  for (const [name, body] of [['nproc', 'echo 8'], ['pgrep', 'exit 1'], ['sleep', 'exit 0'], ...extra]) fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GATE_') && !k.startsWith('BQ_TRAP')));
  return { bin, env: { ...env, PATH: `${bin}:${process.env.PATH}`, GATE_NO_BOARD: '1', GATE_LEFT_PCT: '50', GATE_WEEKLY_LEFT_PCT: '50', GATE_LOADAVG: '0.5 0.5 0.5' }, done: () => fs.rmSync(bin, { recursive: true, force: true }) };
}
/** gate.sh in a child of its own, so two can run at the same moment. */
const gateAsync = (args, env) =>
  new Promise((resolve) => {
    const c = spawn('bash', [GATE, ...args], { env });
    let stdout = '';
    let stderr = '';
    c.stdout.on('data', (d) => (stdout += d));
    c.stderr.on('data', (d) => (stderr += d));
    c.on('close', (status) => resolve({ status, stdout, stderr }));
  });
const lastLine = (r) => r.stdout.trim().split('\n').at(-1);
const rowsOf = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

test('gate.sh: two cars, one lane, one moment: exactly one GO, the other names the holder', async () => {
  const s = standIns();
  const fake = await startFakeGcs({ bucket: BUCKET });
  const runs = path.join(s.bin, 'runs.jsonl');
  try {
    const env = { ...s.env, GATE_LEASE_URL: fake.url, GATE_RUNS_FILE: runs };
    const [a, b] = await Promise.all([gateAsync(['--train', '940', '--car', '947', '--lane', '2'], env), gateAsync(['--train', '940', '--car', '949', '--lane', '2'], env)]);
    const go = [a, b].filter((r) => lastLine(r) === 'GATE: GO');
    const wait = [a, b].filter((r) => r.status === 2);
    assert.equal(go.length, 1, `${a.stdout}\n---\n${b.stdout}`);
    assert.equal(wait.length, 1);
    assert.equal(go[0].status, 0);
    const holder = go[0] === a ? 947 : 949;
    assert.match(lastLine(wait[0]), new RegExp(`^GATE: WAIT \\(lane 2 is held by car #${holder} of train #940 until \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d UTC \\(in 60 min\\); run the gate again once it is free, or start the car in another lane with --lane <k>\\)$`));
    const rows = rowsOf(runs);
    assert.equal(rows.length, 2);
    const goRow = rows.find((r) => r.verdict === 'GO');
    const waitRow = rows.find((r) => r.verdict === 'WAIT');
    assert.deepEqual([goRow.car_issue, goRow.lane, goRow.lease_outcome, goRow.exit_code, goRow.source, typeof goRow.lease_generation], [holder, '2', 'taken', 0, 'gate', 'string']);
    assert.deepEqual([waitRow.lease_outcome, waitRow.lease_holder_car, waitRow.lease_holder_train, waitRow.exit_code, waitRow.lease_expires_at], ['held', holder, 940, 2, goRow.lease_expires_at]);
    assert.deepEqual([goRow.five_hour_left_pct, goRow.usage_from, goRow.cores, goRow.load_1m], [50, 'test', 8, 0.5]);
    assert.equal(lastLine(await gateAsync(['--train', '940', '--car', String(holder), '--lane', '2'], env)), 'GATE: GO');
    const check = await gateAsync(['--check'], env);
    assert.equal(lastLine(check), 'GATE: GO');
    assert.doesNotMatch(check.stdout, /lease/);
    const state = await fake.state();
    assert.deepEqual(Object.keys(state.objects), ['lanes/2.json']);
    assert.equal(rowsOf(runs).at(-1).source, 'check');
    assert.equal(rowsOf(runs).at(-1).lease_outcome, null);
    assert.equal(spawnSync('bash', [GATE, '--train', '940', '--car', '947', '--lane', 'a b'], { env, encoding: 'utf8' }).status, 64);
  } finally {
    fake.close();
    s.done();
  }
});

test('gate.sh: an unreachable store is a WAIT, and no lease is taken for a car that waits', async () => {
  const s = standIns();
  const down = await startFakeGcs({ bucket: BUCKET, mode: 'fail' });
  const up = await startFakeGcs({ bucket: BUCKET });
  const runs = path.join(s.bin, 'runs.jsonl');
  try {
    const r = spawnSync('bash', [GATE, '--train', '940', '--car', '947'], { env: { ...s.env, GATE_LEASE_URL: down.url, GATE_RUNS_FILE: runs }, encoding: 'utf8' });
    assert.deepEqual([r.status, lastLine(r)], [2, 'GATE: WAIT (lane lease unreadable: run the gate again in 5 minutes or more)']);
    assert.equal(rowsOf(runs)[0].lease_outcome, 'unreadable');
    for (const [extra, line] of [[{ GATE_LEFT_PCT: '5' }, 'GATE: WAIT (<10% of the 5-hour window left)'], [{ GATE_LOADAVG: '7.2 7.0 6.0' }, 'GATE: WAIT (load 7.2 7.0 above 6, three quarters of 8 cores)']]) {
      const w = spawnSync('bash', [GATE, '--train', '940', '--car', '948'], { env: { ...s.env, ...extra, GATE_LEASE_URL: up.url, GATE_RUNS_FILE: runs }, encoding: 'utf8' });
      assert.deepEqual([w.status, lastLine(w)], [2, line]);
    }
    assert.deepEqual((await up.state()).objects, {}, 'no lease for a car that waits');
    assert.deepEqual((await up.state()).log, [], 'the store was not even asked');
    assert.deepEqual(rowsOf(runs).map((x) => [x.verdict, x.lease_outcome]), [['WAIT', 'unreadable'], ['WAIT', null], ['WAIT', null]]);
    const plain = spawnSync('bash', [GATE, '--train', '940', '--car', '947'], { env: s.env, encoding: 'utf8' });
    assert.equal(lastLine(plain), 'GATE: GO');
    assert.doesNotMatch(plain.stdout, /lease/);
  } finally {
    down.close();
    up.close();
    s.done();
  }
});

test("gate.sh's verdict reads no journal, and a failed write changes no verdict", async () => {
  const s = standIns([['gcloud', 'echo stand-in-token'], ['bq', 'echo "bq must not run" >&2; exit 1']]);
  const fake = await startFakeGcs({ bucket: BUCKET });
  const log = path.join(s.bin, 'bq.jsonl');
  try {
    const { RT_QUALITY_OFF, ...live } = s.env;
    void RT_QUALITY_OFF;
    const env = { ...live, GATE_LEASE_URL: fake.url, GATE_RUNS_SEND: '1', GATE_WAITS_DIR: path.join(s.bin, 'waits'), NODE_OPTIONS: `--import ${TRAP}`, BQ_TRAP_LOG: log };
    const go = spawnSync('bash', [GATE, '--train', '940', '--car', '947'], { env, encoding: 'utf8' });
    assert.deepEqual([go.status, lastLine(go)], [0, 'GATE: GO'], go.stderr);
    assert.match(go.stderr, /== gate_runs: not written \(gate_runs: 503 .*\); the verdict stands/);
    const wait = spawnSync('bash', [GATE, '--train', '940', '--car', '948'], { env, encoding: 'utf8' });
    assert.equal(wait.status, 2);
    assert.match(lastLine(wait), /^GATE: WAIT \(lane 1 is held by car #947 of train #940 until .+ UTC \(in 60 min\); run the gate again once it is free/);
    const low = spawnSync('bash', [GATE, '--check'], { env: { ...env, GATE_LEFT_PCT: '3' }, encoding: 'utf8' });
    assert.deepEqual([low.status, lastLine(low)], [2, 'GATE: WAIT (<10% of the 5-hour window left)']);
    const calls = rowsOf(log);
    assert.ok(calls.length >= 3, JSON.stringify(calls));
    for (const c of calls) {
      if (c.method === 'GET' && /\/tables\/(gate_runs|train_events)$/.test(c.url)) continue; // the table's schema, read for rt_version
      if (c.method === 'POST' && c.url.endsWith('/queries')) continue; // the notice's memory, after the verdict (#1272)
      assert.equal(c.method, 'POST');
      assert.match(c.url, /\/tables\/(gate_runs|train_events)\/insertAll$/, `only inserts, never a query: ${c.url}`);
    }
    assert.equal(calls.filter((c) => c.url.endsWith('/gate_runs/insertAll')).length, 3, 'one row per run');
    assert.ok(calls.filter((c) => c.url.endsWith('/queries')).length <= 2, 'the GO alone reads its memory, a 5xx asked once more');
    assert.equal(calls.filter((c) => c.url.endsWith('/train_events/insertAll')).length, 1, "the lease's taking");

    fs.rmSync(log);
    const ok = spawnSync('bash', [GATE, '--train', '940', '--car', '947'], { env: { ...env, BQ_TRAP_MODE: 'accept' }, encoding: 'utf8' });
    assert.equal(lastLine(ok), 'GATE: GO');
    assert.doesNotMatch(ok.stderr, /not written/);
    const sent = JSON.parse(rowsOf(log).find((c) => c.url.endsWith('/gate_runs/insertAll')).body).rows[0];
    const columns = writersColumns(JSON.parse(read(`${systemPrefix()}quality/schema/gate_runs.json`)));
    assert.deepEqual(Object.keys(sent.json).sort(), [...columns].sort());
    assert.equal(sent.insertId, ID_OF.gate_runs(sent.json));
    assert.deepEqual([sent.json.verdict, sent.json.lease_outcome, sent.json.train_issue, sent.json.car_issue], ['GO', 'renewed', 940, 947]);
  } finally {
    fake.close();
    s.done();
  }
});

test('the row: usage source, the wait, and a write that fails quietly', async () => {
  assert.deepEqual(usageFrom({ note: '', pct: '45' }), { from: 'live', age_s: 0 });
  assert.deepEqual(usageFrom({ note: 'read 12 s ago', pct: '45' }), { from: 'shared', age_s: 12 });
  assert.deepEqual(usageFrom({ note: 'from the cache, 7 min old: HTTPError 429', pct: '45' }), { from: 'stale', age_s: 420 });
  assert.deepEqual(usageFrom({ note: '', pct: '?' }), { from: 'unreadable', age_s: null });
  assert.deepEqual(usageFrom({ stoodIn: true, pct: '50' }), { from: 'test', age_s: null });

  let w = waitedSeconds({}, { key: '940:947', verdict: 'WAIT', nowMs: T0 });
  assert.equal(w.waited_s, 0);
  w = waitedSeconds(w.waits, { key: '940:947', verdict: 'WAIT', nowMs: T0 + 10 * MIN });
  assert.equal(w.waited_s, 600);
  w = waitedSeconds(w.waits, { key: '940:947', verdict: 'GO', nowMs: T0 + 20 * MIN });
  assert.deepEqual([w.waited_s, w.waits], [1200, {}]);
  assert.equal(waitedSeconds({ '940:947': new Date(T0 - 25 * 3600_000).toISOString() }, { key: '940:947', verdict: 'GO', nowMs: T0 }).waited_s, 0, 'a day-old wait starts again');

  const row = gateRunRow({ verdict: 'WAIT', reason: '<10% of the 5-hour window left', exit: '2', train: '940', car: '947', lane: '1', load: '1.5 2.25', cores: '8', 'lanes-running': '1', reserve: '15', 'weekly-reserve': '10', left: '-3.5 2026-10-15T13:10:00.123+00:00', week: '? HTTPError 429', 'usage-note': '' }, { nowMs: T0, waited: 42 });
  assert.deepEqual([row.five_hour_left_pct, row.five_hour_resets_at, row.weekly_left_pct, row.weekly_resets_at, row.waited_s, row.load_5m], [-3.5, '2026-10-15T13:10:00.123Z', null, null, 42, 2.25]);
  assert.deepEqual(Object.keys(row).sort(), writersColumns(JSON.parse(read(`${systemPrefix()}quality/schema/gate_runs.json`))).sort());
  assert.throws(() => gateRunRow({ verdict: 'MAYBE' }), /GO, WAIT or STOP/);
  const stopOf = (verdict, check) => gateRunRow({ verdict, 'stop-check': check }, { nowMs: T0 }).stop_check;
  assert.deepEqual([stopOf('STOP', 'settings'), stopOf('STOP', 'MARKER-REASON'), stopOf('STOP', ''), stopOf('WAIT', 'load'), row.stop_check], ['settings', null, null, null, null], '#956: a STOP keeps only a closed word');

  const warned = [];
  const r1 = await writeGateRun(row, { env: {}, write: async () => ({ ok: false, error: 'gate_runs: 404 Not found' }), warn: (l) => warned.push(l) });
  const r2 = await writeGateRun(row, { env: {}, write: async () => { throw new Error('boom'); }, warn: (l) => warned.push(l) });
  assert.deepEqual([r1.ok, r2.ok], [false, false]);
  assert.deepEqual(warned, ['== gate_runs: not written (gate_runs: 404 Not found); the verdict stands', '== gate_runs: not written (boom); the verdict stands']);
  const write = process.stderr.write;
  process.stderr.write = () => true;
  try {
    assert.equal(await rowMain(['--verdict=nonsense'], { env: {} }), 0);
  } finally {
    process.stderr.write = write;
  }
});

test('the heartbeat renews and releases, and never fails on a lease', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beat-946-'));
  try {
    const seen = [];
    const opts = { gh: () => restCarsSaid([946, 947]), readStatusImpl: (n) => ({ status: n === 946 ? 'Done' : 'In Progress' }), statusImpl: async () => {}, dir, clock: null, load: null };
    const s = await beat(940, { ...opts, leasesImpl: async (o) => (seen.push(o), ['lane 1: released (car #946 is Done)']) });
    assert.deepEqual(seen, [{ train: 940, statuses: { 946: 'Done', 947: 'In Progress' } }]);
    assert.deepEqual(s.leases, ['lane 1: released (car #946 is Done)']);
    const blind = await beat(940, { ...opts, gh: () => { throw new Error('rate limited'); }, leasesImpl: async (o) => (seen.push(o), []) });
    assert.equal(seen.at(-1).statuses, null, 'the board unreadable: no statuses, so nothing is released');
    assert.equal(blind.leases, undefined);
    const down = await beat(940, { ...opts, leasesImpl: async () => { throw new Error('HTTP 503'); } });
    assert.deepEqual(down.leases, ['not reached (HTTP 503); they run out by themselves after their TTL']);
    assert.match(down.line, /done/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the contract: gate_runs, lease_released, setup.sh, the signal', () => {
  const columns = JSON.parse(read(`${systemPrefix()}quality/schema/gate_runs.json`));
  for (const c of ['train_issue', 'car_issue', 'verdict', 'recorded_at']) assert.ok(gateSql([940]).bigquery.includes(c) && columns.some((x) => x.name === c), c);
  assert.equal(columns.find((c) => c.name === 'recorded_at').mode, 'REQUIRED');
  const row = leaseEventRow({ stage: 'lease_released', lease: { lease_id: '940-947-1-1', lane: '1', train: 940, car: 947, holder: 'h', taken_at: 'x', renewed_at: 'x', expires_at: 'x', ttl_s: 60 }, ts: '2026-10-15T12:00:00Z', source: 'heartbeat' });
  assert.deepEqual([row.stage, row.car_issue, row.ts, row.lane, row.event_id], ['lease_released', 947, '2026-10-15T12:00:00.000Z', '1', '940:lease_released:940-947-1-1']);
  const setup = read(`${systemPrefix()}quality/setup.sh`);
  assert.match(setup, /^table gate_runs recorded_at train_issue,verdict "/m);
  assert.ok(VIEWS.includes('gate_runs_latest'));
  assert.match(read(`${systemPrefix()}quality/views/gate_runs_latest.sql`), /CREATE OR REPLACE VIEW `\{\{project\}\}\.\{\{dataset\}\}\.gate_runs_latest` AS/);
  const seen = [];
  runGate({ spawn: (cmd, args, o) => (seen.push(o.env.GATE_SOURCE), { status: 0, stdout: 'GATE: GO\n' }), env: {} });
  assert.deepEqual(seen, ['signal']);
  const gate = read(`${systemPrefix()}train/gate.sh`);
  const lastCeiling = gate.lastIndexOf('[ "$over" = 1 ] && ceiling_wait');
  const leaseAt = gate.indexOf('$here/train/lease.mjs" take');
  assert.ok(lastCeiling > 0 && leaseAt > lastCeiling && gate.indexOf('verdict GO "" 0') > leaseAt);
  assert.equal(gate.match(/echo "GATE: /g).length, 2, 'the GATE: line is printed by verdict() alone');
});

test('round 1: live means live, one lane fails alone, one TTL, one wait per car', async () => {
  const lease = { lease_id: 'x', lane: '1', train: 940, car: 947, holder: 'h', taken_at: '2026-10-15T12:00:00.000Z', renewed_at: '2026-10-15T12:00:00.000Z', expires_at: '2026-10-15T13:00:00.000Z', ttl_s: 3600 };
  assert.match(describe(lease, Date.parse('2026-10-15T12:59:40Z')), /until 2026-10-15 13:00 UTC \(in 1 min\)/);
  assert.match(describe(lease, Date.parse('2026-10-15T13:00:20Z')), /expired at 2026-10-15 13:00 UTC \(0 min ago\): it may be taken over/);

  assert.equal(ttlMsOf({ GATE_LEASE_TTL_MIN: '5' }), 5 * MIN);
  assert.equal(ttlMsOf({ GATE_LEASE_TTL_MIN: '' }), TTL_MIN * MIN, 'an empty variable is unset: the system\'s default');
  assert.equal(TTL_MIN, 60);
  for (const bad of ['0', '-1', 'x', String(25 * 60)]) assert.throws(() => ttlMsOf({ GATE_LEASE_TTL_MIN: bad }), /\(GATE_LEASE_TTL_MIN\) is not a number of minutes over 0 and at most a day/, bad);

  await withStore(async ({ store }) => {
    for (const [lane, car] of [['1', 945], ['2', 946], ['3', 947]]) await take({ store, lane, train: 940, car, now: clock(T0) });
    const flaky = { ...store, replace: (name, body, g) => (name === objectName('2') ? Promise.reject(new Error('HTTP 503')) : store.replace(name, body, g)) };
    const was = process.env.GATE_LEASE_TTL_MIN;
    process.env.GATE_LEASE_TTL_MIN = '5';
    let r;
    try {
      r = await syncLeases({ store: flaky, train: 940, statuses: { 945: 'Done', 946: 'In Progress', 947: 'In Progress' }, now: clock(T0 + MIN) });
    } finally {
      if (was === undefined) delete process.env.GATE_LEASE_TTL_MIN;
      else process.env.GATE_LEASE_TTL_MIN = was;
    }
    assert.deepEqual(r.released.map((l) => l.car), [945], "lane 1's release kept for its row");
    assert.deepEqual(r.lines, ['lane 1: released (car #945 is Done)', "lane 2: car #946's lease not reached (HTTP 503)", 'lane 3: renewed for car #947 until 2026-10-15 12:06 UTC']);
    await take({ store, lane: '4', train: 940, car: 946, now: clock(T0) });
    const failing = { ...store, remove: (name, g) => (name === objectName('2') ? Promise.reject(new Error('HTTP 503')) : store.remove(name, g)) };
    const rows = [];
    const lines = await carEndLeases({ store: failing, train: 940, car: 946, write: async (x) => (rows.push(...x), { ok: true }) });
    assert.deepEqual(lines, ["lane 2: car #946's lease was not reached (HTTP 503)", "lane 4: released at car #946's end"]);
    assert.deepEqual(rows.map((x) => x.lane), ['4']);
  });

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'waits-946-'));
  try {
    assert.deepEqual([keepWait({ dir, key: '940:947', verdict: 'WAIT', nowMs: T0 }), keepWait({ dir, key: '940:948', verdict: 'WAIT', nowMs: T0 })], [0, 0]);
    assert.equal(keepWait({ dir, key: '940:947', verdict: 'WAIT', nowMs: T0 + 10 * MIN }), 600);
    assert.equal(keepWait({ dir, key: '940:948', verdict: 'GO', nowMs: T0 + 20 * MIN }), 1200, "the other car's wait survived");
    assert.equal(keepWait({ dir, key: '940:948', verdict: 'GO', nowMs: T0 + 21 * MIN }), 0, 'cleared at its GO');
    assert.equal(keepWait({ dir, key: '940:947', verdict: 'WAIT', nowMs: T0 + 25 * 3600_000 }), 0, 'a day old: started again');
    assert.equal(keepWait({ dir, key: '940:947', verdict: 'GO', nowMs: T0 + 25 * 3600_000 + 5 * MIN }), 300, 'from the new start');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#1441: a refused TTL stops take and renew, never show, release or break', async () => {
  await withStore(async ({ store }) => {
    const out = [];
    const write = process.stdout.write;
    const werr = process.stderr.write;
    const was = process.env.GATE_LEASE_TTL_MIN;
    process.stdout.write = (s) => (out.push(String(s)), true);
    process.stderr.write = (s) => (out.push(String(s)), true);
    process.env.GATE_LEASE_TTL_MIN = 'abc';
    let codes;
    try {
      codes = [
        await leaseMain(['take', '--lane', '1', '--train', '940', '--car', '947'], { store, now: clock(T0) }),
        await leaseMain(['renew', '--lane', '1', '--train', '940', '--car', '947'], { store, now: clock(T0) }),
        await leaseMain(['take', '--lane', '1', '--train', '940', '--car', '947', '--ttl-min', '5'], { store, now: clock(T0) }),
        await leaseMain(['show'], { store, now: clock(T0) }),
        await leaseMain(['release', '--train', '940', '--car', '947'], { store, now: clock(T0) }),
        await leaseMain(['break', '--lane', '2'], { store, now: clock(T0) }),
      ];
    } finally {
      process.stdout.write = write;
      process.stderr.write = werr;
      if (was === undefined) delete process.env.GATE_LEASE_TTL_MIN;
      else process.env.GATE_LEASE_TTL_MIN = was;
    }
    assert.deepEqual(codes, [1, 1, 0, 0, 0, 2], out.join(''));
    assert.match(out.join(''), /unreadable \(.*\(GATE_LEASE_TTL_MIN\) is not a number of minutes/);
  });
  await withStore(async ({ store }) => {
    for (const [lane, car] of [['1', 945], ['2', 946]]) await take({ store, lane, train: 940, car, ttlMs: 60 * MIN, now: clock(T0) });
    const was = process.env.GATE_LEASE_TTL_MIN;
    process.env.GATE_LEASE_TTL_MIN = 'abc';
    let r;
    try {
      r = await syncLeases({ store, train: 940, statuses: { 945: 'Done', 946: 'In Progress' }, now: clock(T0 + MIN) });
    } finally {
      if (was === undefined) delete process.env.GATE_LEASE_TTL_MIN;
      else process.env.GATE_LEASE_TTL_MIN = was;
    }
    assert.deepEqual(r.released.map((l) => l.car), [945]);
    assert.equal(r.lines[0], 'lane 1: released (car #945 is Done)');
    assert.match(r.lines[1], /^lane 2: car #946's lease not reached \(.*\(GATE_LEASE_TTL_MIN\) is not a number of minutes/);
  });
});

test('#1492 C7: a refused configuration is `unreadable`, exit 1, for show, release and break with no store given', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lease-1492-'));
  try {
    fs.mkdirSync(path.join(home, '.config', OLD_MACHINE_NAMES.dir), { recursive: true });
    fs.writeFileSync(path.join(home, '.config', OLD_MACHINE_NAMES.dir, 'notify.env'), 'RT_NTFY_TOPCI=x\n');
    const env = { PATH: process.env.PATH, HOME: home };
    const lease = path.join(systemRoot(), 'train/lease.mjs');
    for (const args of [['show'], ['release', '--train', '940', '--car', '947'], ['break', '--lane', '2']]) {
      const r = spawnSync(process.execPath, [lease, ...args], { env, encoding: 'utf8', timeout: 30_000 });
      assert.equal(r.status, 1, `${args[0]}: ${r.stdout}${r.stderr}`);
      assert.match(r.stdout, /^lease: unreadable \(.*notify\.env, line 1: RT_NTFY_TOPCI, which no tool reads/, args[0]);
      assert.doesNotMatch(r.stderr, /ConfigError|at .*lease\.mjs/, `${args[0]}: no stack`);
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('gate.sh: a lease taken before lease.mjs was killed is a GO, not a WAIT', async () => {
  const s = standIns([['gcloud', `exec ${process.execPath} -e "setTimeout(() => {}, 60000)"`]]);
  const fake = await startFakeGcs({ bucket: BUCKET });
  try {
    const { RT_QUALITY_OFF, ...live } = s.env;
    void RT_QUALITY_OFF;
    const r = await gateAsync(['--train', '940', '--car', '947', '--lane', '3'], { ...live, GATE_LEASE_URL: fake.url, GATE_LEASE_TIMEOUT_S: '3' });
    assert.deepEqual([r.status, lastLine(r)], [0, 'GATE: GO'], r.stdout);
    assert.match(r.stdout, /^lease: lane 3 was taken for car #947 before lease\.mjs stopped \(exit 124\): the car goes on with it$/m);
    assert.deepEqual(Object.keys((await fake.state()).objects), ['lanes/3.json']);
  } finally {
    fake.close();
    s.done();
  }
});
