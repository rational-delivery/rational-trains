import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { systemRoot } from '../../lib/system-root.mjs';
import { rtVersion } from '../../lib/version.mjs';
import { TABLES } from '../../quality/journal-check.mjs';
import { FIELDS, main as exporter, normalizeTelemetry } from '../../quality/telemetry.mjs';
import { CARS, INSTALLS, flatten, main, serve, sha256 } from '../../quality/telemetry/receiver.mjs';
import { asNext, NEXT_COLUMNS, underNext, V1_CAR, V1_REGISTER } from './fixtures/telemetry-v1/next.mjs';

const RT = systemRoot();
const PROJECT = 'example-project';
const T0 = Date.parse('2026-11-04T09:00:00Z');
const HOUR = 3_600_000;
const REGISTER = { v: 1, rt_version: '0.7.13', os: 'linux' };
const SAMPLE = await (async () => {
  let out = '';
  assert.equal(await exporter(['--sample'], { out: (s) => (out += s), err: () => {} }), 0);
  return JSON.parse(out);
})();
const envelope = (/** @type {number} */ i, prs = 1) => ({ ...SAMPLE, car_key: sha256(`car ${i}`), car: { ...SAMPLE.car, prs } });
const table = (/** @type {string} */ name) => JSON.parse(fs.readFileSync(path.join(RT, 'quality/telemetry/tables', `${name}.json`), 'utf8'));

/** A column of a row that its table lacks, nested records included, as BigQuery names it. */
const unknownColumn = (row, columns) => {
  for (const [key, value] of Object.entries(row)) {
    const column = columns.find((c) => c.name === key);
    if (!column) return key;
    const inner = column.type === 'RECORD' ? value.map((item) => unknownColumn(item, column.fields)).find(Boolean) : null;
    if (inner) return `${key}.${inner}`;
  }
  return null;
};

/** BigQuery's REST as the receiver calls it: rows streamed per table, a column the table lacks refused, its two lookups answered from them. */
function standIn({ failCars = 0, carColumns = table(CARS) } = {}) {
  const rows = { [INSTALLS]: [], [CARS]: [] };
  const ids = { [INSTALLS]: [], [CARS]: [] };
  const columnsOf = { [INSTALLS]: table(INSTALLS), [CARS]: carColumns };
  const queries = [];
  let failures = failCars;
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    assert.ok(u.startsWith(`https://bigquery.googleapis.com/bigquery/v2/projects/${PROJECT}/`), u);
    const body = JSON.parse(String(init.body));
    const insert = u.match(/\/datasets\/rt_telemetry\/tables\/(\w+)\/insertAll$/);
    if (insert) {
      if (insert[1] === CARS && failures-- > 0) return new Response('{"error":{"message":"backend error"}}', { status: 500 });
      const index = body.rows.findIndex((r) => unknownColumn(r.json, columnsOf[insert[1]]));
      if (index >= 0) return Response.json({ insertErrors: [{ index, errors: [{ reason: 'invalid', location: unknownColumn(body.rows[index].json, columnsOf[insert[1]]), message: 'no such field.' }] }] });
      rows[insert[1]].push(...body.rows.map((r) => r.json));
      ids[insert[1]].push(...body.rows.map((r) => r.insertId));
      return Response.json({});
    }
    assert.ok(u.endsWith('/queries'), u);
    queries.push(body.query);
    const [{ name, parameterValue }] = body.queryParameters;
    const hashes = Map.groupBy(rows[INSTALLS], (r) => r.token_hash);
    const answer = (fields, out) => Response.json({ jobComplete: true, schema: { fields: fields.map((f) => ({ name: f })) }, rows: out.map((r) => ({ f: r.map((v) => ({ v: v == null ? null : String(v) })) })) });
    if (name === 'hash') {
      const mine = hashes.get(parameterValue.value) ?? [];
      return answer(['n', 'revoked'], [[mine.length, mine.length ? mine.some((r) => r.revoked) : null]]);
    }
    return answer(['token_hash', 'revoked'], [...hashes].filter(([h]) => h.startsWith(parameterValue.value)).map(([h, mine]) => [h, mine.some((r) => r.revoked)]));
  };
  return { rows, ids, queries, fetchImpl };
}

async function start(journal, { front = 'mapping', clock = { now: T0 } } = {}) {
  const logs = [];
  const server = await serve({ port: 0, project: PROJECT, front, fetchImpl: journal.fetchImpl, token: () => 'stand-in', now: () => clock.now, log: (l) => logs.push(l) });
  const base = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  const call = async (route, { body = undefined, token = undefined, headers = {} } = {}) => {
    const init = { method: route === '/v1/health' ? 'GET' : 'POST', headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: body === undefined || typeof body === 'string' || body instanceof ReadableStream ? body : JSON.stringify(body) };
    const res = await fetch(`${base}${route}`, body instanceof ReadableStream ? { ...init, duplex: 'half' } : init);
    const text = await res.text();
    return { status: res.status, text, json: text ? JSON.parse(text) : null };
  };
  const register = async (headers = {}) => (await call('/v1/register', { body: REGISTER, headers })).json.token;
  const close = () => new Promise((resolve) => (server.closeAllConnections(), server.close(resolve)));
  return { call, register, logs, close };
}

// protects: a token stored as itself, a car taken with an unknown token, or one car taken twice
test('register answers a token once and stores its hash; its car is 202, again 409; an unknown token is 401', async () => {
  const journal = standIn();
  const r = await start(journal);
  try {
    const reg = await r.call('/v1/register', { body: REGISTER });
    assert.equal(reg.status, 201);
    assert.deepEqual(Object.keys(reg.json), ['token']);
    assert.match(reg.json.token, /^[A-Za-z0-9_-]{43}$/);
    assert.deepEqual(journal.rows[INSTALLS], [{ token_hash: sha256(reg.json.token), day: '2026-11-04', revoked: false, rt_version: '0.7.13', os: 'linux' }]);
    assert.notEqual(await r.register(), reg.json.token);
    assert.equal((await r.call('/v1/cars', { token: reg.json.token, body: envelope(1) })).status, 202);
    assert.equal((await r.call('/v1/cars', { token: reg.json.token, body: envelope(1) })).status, 409);
    assert.equal(journal.rows[CARS].length, 1);
    assert.deepEqual(journal.queries, [], 'a token this instance made needs no lookup');
    for (const token of [undefined, 'short', crypto.randomBytes(32).toString('base64url')]) assert.equal((await r.call('/v1/cars', { token, body: envelope(2) })).status, 401, String(token));
    assert.equal(journal.queries.length, 1, 'only the well-formed unknown token is looked up');
    assert.match(journal.queries[0], /FROM `example-project\.rt_telemetry\.telemetry_installs` WHERE token_hash = @hash/);
  } finally {
    await r.close();
  }
});

// protects: a car's daily re-export at the same prs refused as a repeat and lost, or one export stored twice
test("a car_key is taken again with more prs, or as many and other bytes; fewer, or the export it took in any spacing, is 409; the readers' rule picks the re-export", async () => {
  const journal = standIn();
  const clock = { now: T0 };
  const r = await start(journal, { clock });
  try {
    const token = await r.register();
    const send = async (body) => (await r.call('/v1/cars', { token, body })).status;
    const unverified = (prs) => ({ ...envelope(7, prs), stages: { ...SAMPLE.stages, live_to_verified: null } });
    const statuses = [];
    for (const prs of [1, 1, 3, 2, 3]) statuses.push(await send(unverified(prs)));
    clock.now += 24 * HOUR;
    statuses.push(await send(envelope(7, 3)), await send(JSON.stringify(envelope(7, 3), null, 1)));
    assert.deepEqual(statuses, [202, 409, 202, 409, 409, 202, 409]);
    assert.deepEqual(journal.rows[CARS].map((row) => [row.car_prs, row.stages_live_to_verified, row.received_day]), [[1, null, '2026-11-04'], [3, null, '2026-11-04'], [3, 300, '2026-11-05']]);
    const [newest] = journal.rows[CARS].toSorted((a, b) => b.car_prs - a.car_prs || b.received_day.localeCompare(a.received_day));
    assert.deepEqual(newest, { received_day: '2026-11-05', received_at: '2026-11-05T09:00:00.000Z', ...flatten(envelope(7, 3)) });
    assert.equal(new Set(journal.ids[CARS]).size, 3, 'each export its own insertId');
    assert.ok(journal.ids[CARS].every((id) => id.length <= 128), "BigQuery's insertId is 128 characters at most");
  } finally {
    await r.close();
  }
});

// protects: #605 a daily export and the arrival's re-export of one car on one UTC day, stored as two rows the readers cannot order
test("two exports of one car on one day: the readers' rule keeps the later, by received_at", async () => {
  const journal = standIn();
  const clock = { now: T0 };
  const r = await start(journal, { clock });
  try {
    const token = await r.register();
    const daily = { ...envelope(9), stages: { ...SAMPLE.stages, merged_to_live: null, live_to_verified: null } };
    assert.equal((await r.call('/v1/cars', { token, body: daily })).status, 202);
    clock.now += 6 * HOUR;
    assert.equal((await r.call('/v1/cars', { token, body: envelope(9) })).status, 202);
    const rows = journal.rows[CARS];
    assert.deepEqual(rows.map((row) => [row.received_day, row.received_at]), [['2026-11-04', '2026-11-04T09:00:00.000Z'], ['2026-11-04', '2026-11-04T15:00:00.000Z']]);
    const [kept] = rows.toSorted((a, b) => b.car_prs - a.car_prs || b.received_at.localeCompare(a.received_at));
    assert.equal(kept.stages_live_to_verified, SAMPLE.stages.live_to_verified, "the arrival's export, its stages filled");
    assert.equal(table(CARS).find((c) => c.name === 'received_at')?.mode, 'NULLABLE', 'a row stored before it has none');
  } finally {
    await r.close();
  }
});

// protects: a twin refused 409, and so claimed, while the insert ahead of it fails
test('two identical exports in flight: the first insert held, then failed, is 503; the second is 202 under the same insertId, and only then a repeat is 409', async () => {
  const journal = standIn();
  const reached = Promise.withResolvers();
  const held = Promise.withResolvers();
  const store = journal.fetchImpl;
  let first = null;
  journal.fetchImpl = async (url, init) => {
    if (first || !String(url).endsWith(`/${CARS}/insertAll`)) return store(url, init);
    first = JSON.parse(String(init.body)).rows[0].insertId;
    reached.resolve();
    await held.promise;
    return new Response('{"error":{"message":"backend error"}}', { status: 500 });
  };
  const r = await start(journal);
  try {
    const token = await r.register();
    const one = r.call('/v1/cars', { token, body: envelope(9) });
    await reached.promise;
    const two = await r.call('/v1/cars', { token, body: envelope(9) });
    held.resolve();
    assert.deepEqual([(await one).status, two.status], [503, 202]);
    assert.deepEqual(journal.ids[CARS], [first]);
    assert.equal((await r.call('/v1/cars', { token, body: envelope(9) })).status, 409);
  } finally {
    await r.close();
  }
});

// protects: a sender's value echoed back or stored, or an envelope off fields.json written
test('an extra field or a text where a number belongs is 400 naming the field, never its value, and nothing is written', async () => {
  const journal = standIn();
  const r = await start(journal);
  try {
    const token = await r.register();
    const odd = { ...envelope(3), title: 'MARKER-VALUE-1', car: { ...envelope(3).car, prs: 'MARKER-VALUE-2' } };
    const car = await r.call('/v1/cars', { token, body: odd });
    assert.equal(car.status, 400);
    assert.deepEqual(car.json.fields.sort(), ['"title"', 'car.prs']);
    const reg = await r.call('/v1/register', { body: { v: 1, rt_version: 'MARKER-VALUE-3', os: 'MARKER-VALUE-4', extra: 'MARKER-VALUE-5' } });
    assert.deepEqual([reg.status, reg.json.fields], [400, ['"extra"', 'rt_version', 'os']]);
    const broken = await r.call('/v1/cars', { token, body: '{"car_key": "MARKER-VALUE-6"' });
    assert.deepEqual([broken.status, broken.json.fields], [400, ['envelope']]);
    for (const answer of [car, reg, broken]) assert.doesNotMatch(answer.text, /MARKER-VALUE/);
    assert.deepEqual([journal.rows[CARS].length, journal.rows[INSTALLS].length], [0, 1]);
  } finally {
    await r.close();
  }
});

// protects: a flood of cars from one token, or of registrations from one address, stored without a brake
test('the 201st car of a day from one token is 429, the 11th registration of an hour from one address too; a body over 16 KB is 413', async () => {
  const journal = standIn();
  const clock = { now: T0 };
  const r = await start(journal, { clock });
  try {
    const token = await r.register();
    const statuses = [];
    for (let i = 0; i < 200; i += 1) statuses.push((await r.call('/v1/cars', { token, body: envelope(1000 + i) })).status);
    assert.deepEqual([...new Set(statuses)], [202]);
    assert.equal((await r.call('/v1/cars', { token, body: envelope(1200) })).status, 429);
    assert.equal((await r.call('/v1/cars', { token, body: envelope(1201) })).status, 429);
    assert.deepEqual(r.logs, [`telemetry receiver: token ${sha256(token).slice(0, 12)} reached its 200 cars of 2026-11-04`], 'logged once a day, its hash cut to the prefix --revoke takes');
    clock.now += 24 * HOUR;
    assert.equal((await r.call('/v1/cars', { token, body: envelope(1200) })).status, 202, 'a new day starts again, the token looked up once more');

    const from = (ip) => ({ 'x-forwarded-for': ip });
    const hour = [];
    for (let i = 0; i < 11; i += 1) hour.push((await r.call('/v1/register', { body: REGISTER, headers: from('203.0.113.5') })).status);
    assert.deepEqual(hour, [...Array(10).fill(201), 429]);
    assert.equal((await r.call('/v1/register', { body: REGISTER, headers: from('203.0.113.6') })).status, 201);
    clock.now += HOUR;
    assert.equal((await r.call('/v1/register', { body: REGISTER, headers: from('203.0.113.5') })).status, 201);

    const big = JSON.stringify({ ...envelope(5), pad: 'x'.repeat(16 * 1024) });
    assert.equal((await r.call('/v1/cars', { token, body: big })).status, 413);
    const chunks = [big.slice(0, 9000), big.slice(9000)].map((s) => new TextEncoder().encode(s));
    const streamed = new ReadableStream({ pull: (c) => (chunks.length ? c.enqueue(chunks.shift()) : c.close()) });
    assert.equal((await r.call('/v1/cars', { token, body: streamed })).status, 413, 'a body with no length is cut at the limit too');
    assert.equal(journal.rows[CARS].length, 201);
  } finally {
    await r.close();
  }
});

// protects: a car the store did not take left marked as taken, so its retry is refused
test('a car the store refuses is 503, and its retry is taken', async () => {
  const journal = standIn({ failCars: 1 });
  const r = await start(journal);
  try {
    const token = await r.register();
    const refused = await r.call('/v1/cars', { token, body: envelope(9) });
    assert.deepEqual([refused.status, refused.json.error], [503, 'the store did not answer: try again later']);
    assert.match(r.logs[0], /^telemetry receiver: POST \/v1\/cars: telemetry_cars: 500 /);
    assert.equal((await r.call('/v1/cars', { token, body: envelope(9) })).status, 202);
  } finally {
    await r.close();
  }
});

// protects: the per-address limit read from a header the client chose
test('behind the mapping the limit counts the last X-Forwarded-For hop and ignores CF-Connecting-IP; behind the Worker it counts CF-Connecting-IP', async () => {
  const headers = (i, cf = `10.1.0.${i}`) => ({ 'x-forwarded-for': `10.0.0.${i}, 198.51.100.7`, 'cf-connecting-ip': cf });
  const burst = async (r, cf) => {
    const out = [];
    for (let i = 0; i < 11; i += 1) out.push((await r.call('/v1/register', { body: REGISTER, headers: headers(i, cf) })).status);
    return out;
  };
  const mapping = await start(standIn());
  const worker = await start(standIn(), { front: 'worker' });
  try {
    const ten = [...Array(10).fill(201), 429];
    assert.deepEqual(await burst(mapping), ten, 'the client-chosen first hops and CF-Connecting-IP change nothing');
    assert.deepEqual(await burst(worker), Array(11).fill(201), 'eleven addresses behind the Worker, whatever X-Forwarded-For says');
    assert.deepEqual(await burst(worker, '10.2.0.1'), ten);
  } finally {
    await mapping.close();
    await worker.close();
  }
});

// protects: a revoked token taking cars from the warm cache, a restart refusing a car it lost track of, or health reading the store
test('a token revoked through /v1/revoke is 401 at once, cache warm; --revoke reaches the running receiver within its cache; a restart takes a car_key again; health is 200', async () => {
  const journal = standIn();
  const clock = { now: T0 };
  const r = await start(journal, { clock });
  let again = null;
  try {
    const a = await r.register();
    assert.equal((await r.call('/v1/cars', { token: a, body: envelope(1) })).status, 202);
    const revoked = await r.call('/v1/revoke', { token: a });
    assert.deepEqual([revoked.status, revoked.json], [200, { revoked: true }]);
    assert.deepEqual(journal.rows[INSTALLS].at(-1), { token_hash: sha256(a), day: '2026-11-04', revoked: true, os: null }, "the seam leaves a null rt_version out, which the table reads as NULL");
    assert.equal((await r.call('/v1/cars', { token: a, body: envelope(2) })).status, 401);
    assert.equal((await r.call('/v1/revoke', { token: a })).status, 401);
    assert.deepEqual(journal.queries, [], 'refused from the cache, with no lookup');

    const b = await r.register();
    assert.equal((await r.call('/v1/cars', { token: b, body: envelope(3) })).status, 202);
    let out = '';
    let err = '';
    const ours = (argv) => main(argv, { out: (s) => (out += s), err: (s) => (err += s), fetchImpl: journal.fetchImpl, token: () => 'stand-in', now: () => clock.now });
    assert.equal(await ours(['--revoke', sha256(b).slice(0, 12), '--project', PROJECT]), 0, err);
    assert.match(out, /revoked; the running receiver refuses it once its cache drops it, within 10 minutes/);
    assert.equal(journal.rows[INSTALLS].filter((row) => row.token_hash === sha256(b) && row.revoked).length, 1);
    assert.equal((await r.call('/v1/cars', { token: b, body: envelope(4) })).status, 202, 'taken while its cache entry lives');
    clock.now += 10 * 60_000 + 1;
    assert.equal((await r.call('/v1/cars', { token: b, body: envelope(5) })).status, 401);
    assert.equal(await ours(['--revoke', sha256(b).slice(0, 12), '--project', PROJECT]), 0);
    assert.match(out, /is revoked already/);
    journal.rows[INSTALLS].push(...['0', '1'].map((d) => ({ token_hash: `abcdef0123${d.repeat(54)}`, day: '2026-11-04', revoked: false })));
    assert.equal(await ours(['--revoke', 'abcdef0123', '--project', PROJECT]), 1);
    assert.equal(await ours(['--revoke', 'ffffffffff', '--project', PROJECT]), 1);
    assert.match(err, /abcdef0123 begins 2 tokens' hashes: give more of it\n.*no registered token's hash begins ffffffffff/s);
    assert.equal(await ours(['--revoke', 'abc', '--project', PROJECT]), 64, 'a prefix of 8 hex at least');
    assert.equal(await ours(['--revoke', 'abcdef0123']), 64, 'the project is named, never a default');

    const c = await r.register();
    assert.equal((await r.call('/v1/cars', { token: c, body: envelope(6) })).status, 202);
    again = await start(journal, { clock });
    const looked = journal.queries.length;
    assert.equal((await again.call('/v1/cars', { token: c, body: envelope(6) })).status, 202, 'a started receiver holds no car_key yet');
    assert.equal(journal.queries.length, looked + 1, 'its token is looked up in the table');
    const rows = JSON.stringify(journal.rows);
    const health = await again.call('/v1/health');
    assert.deepEqual([health.status, health.json], [200, { ok: true, version: rtVersion(), supported: [1, 2, 3] }]);
    assert.deepEqual([journal.queries.length, JSON.stringify(journal.rows)], [looked + 1, rows], 'health reads and writes nothing');
  } finally {
    await r.close();
    await again?.close();
  }
});

/** fields.json's fields as BigQuery columns: an object's joined by `_`, a list a repeated record, the nullable ones and a counts field or key added after v 1 NULLABLE. */
function columns(fields, prefix = '') {
  const types = { integer: 'INTEGER', number: 'FLOAT', string: 'STRING', boolean: 'BOOLEAN' };
  return Object.entries(fields).flatMap(([key, spec]) => {
    const name = `${prefix}${key}`;
    if (spec.type === 'counts') return [...FIELDS.lists[spec.list], 'other'].map((k) => ({ name: `${name}_${k}`, type: 'INTEGER', mode: spec.since || FIELDS.values_since[spec.list]?.[k] ? 'NULLABLE' : 'REQUIRED' }));
    if (spec.type === 'object') return columns(spec.fields, `${name}_`);
    if (spec.type === 'array') return [{ name, type: 'RECORD', mode: 'REPEATED', fields: columns(spec.items.fields) }];
    return [{ name, type: spec.type === 'const' ? (typeof spec.value === 'number' ? 'INTEGER' : 'STRING') : types[spec.type], mode: spec.null ? 'NULLABLE' : 'REQUIRED' }];
  });
}

// protects: a stored row that groups cars by installation or names an address, or a table drifting from fields.json
test("no stored row holds the token, its hash or the address; telemetry_cars.json's columns are fields.json's fields and the received day", async () => {
  const journal = standIn();
  const r = await start(journal);
  try {
    const at = { 'x-forwarded-for': '198.51.100.23' };
    const token = await r.register(at);
    const sent = { ...envelope(8), findings: { ...SAMPLE.findings, by_severity: { ...SAMPLE.findings.by_severity, P2: 4 } } };
    assert.equal((await r.call('/v1/cars', { token, body: sent, headers: at })).status, 202);
    const stored = JSON.stringify(journal.rows);
    assert.ok(!stored.includes(token) && !stored.includes('198.51.100.23'), 'no token and no address in any row');
    assert.ok(!JSON.stringify(journal.rows[CARS]).includes(sha256(token)), "no token hash in a car's row");
    const [row] = journal.rows[CARS];
    assert.deepEqual(row, { received_day: '2026-11-04', received_at: '2026-11-04T09:00:00.000Z', ...flatten(sent) });
    assert.deepEqual([row.car_prs, row.findings_by_severity_P2, row.setup_os, row.reviews], [1, 4, sent.setup.os, sent.reviews]);

    const cars = table(CARS);
    const since = (keep) => columns(Object.fromEntries(Object.entries(FIELDS.fields).filter(([, f]) => keep(f.since ?? 1))));
    assert.deepEqual(cars, [{ name: 'received_day', type: 'DATE', mode: 'REQUIRED' }, ...since((v) => v === 1), { name: 'received_at', type: 'TIMESTAMP', mode: 'NULLABLE' }, ...since((v) => v > 1)], "a later version's columns at the end");
    assert.deepEqual(Object.keys(row).sort(), cars.map((c) => c.name).sort());
    assert.deepEqual(Object.keys(row.reviews[0]).sort(), cars.find((c) => c.name === 'reviews').fields.map((c) => c.name).sort());
    assert.deepEqual(table(INSTALLS).map((c) => c.name), Object.keys(journal.rows[INSTALLS][0]));
    assert.deepEqual([TABLES.includes(CARS), TABLES.includes(INSTALLS), fs.existsSync(path.join(RT, 'quality/schema', `${CARS}.json`))], [false, false, false]);
  } finally {
    await r.close();
  }
});

// protects: an adopter's older client refused by a newer receiver, or its row carrying a column the table lacks
test("0.7.15's frozen registration and car are 201 and 202 at the tip, and its row is telemetry_cars.json's columns", async () => {
  const journal = standIn();
  const r = await start(journal);
  try {
    const reg = await r.call('/v1/register', { body: V1_REGISTER });
    assert.equal(reg.status, 201, reg.text);
    assert.equal((await r.call('/v1/cars', { token: reg.json.token, body: V1_CAR })).status, 202);
    const [row] = journal.rows[CARS];
    assert.deepEqual(row, { received_day: '2026-11-04', received_at: '2026-11-04T09:00:00.000Z', ...flatten(normalizeTelemetry(V1_CAR)) });
    assert.deepEqual(Object.keys(row).sort(), table(CARS).map((c) => c.name).sort());
    assert.deepEqual(journal.rows[INSTALLS][0].rt_version, '0.7.15');
  } finally {
    await r.close();
  }
});

// protects: #956 G14 a v1 car's unknown error counts stored as zeros, a v2 car's measured zeros lost, or a text taken as a count
test('a v1 car stores NULL in every errors column, a v2 car its measured zeros and counts; a text in errors is 400 naming the key', async () => {
  const journal = standIn();
  const r = await start(journal);
  try {
    const token = await r.register();
    const v2 = { ...envelope(11), errors: { ...SAMPLE.errors, gate_load: 2 } };
    assert.deepEqual([V1_CAR.v, Object.hasOwn(V1_CAR, 'errors'), v2.v], [1, false, 3]);
    assert.equal((await r.call('/v1/cars', { token, body: V1_CAR })).status, 202);
    assert.equal((await r.call('/v1/cars', { token, body: v2 })).status, 202);
    const errorsOf = (row) => Object.fromEntries(Object.entries(row).filter(([k]) => k.startsWith('errors_')));
    const [v1Row, v2Row] = journal.rows[CARS].map(errorsOf);
    const codes = [...FIELDS.lists.error_code, 'other'];
    assert.deepEqual(v1Row, Object.fromEntries(codes.map((k) => [`errors_${k}`, null])));
    assert.deepEqual(v2Row, Object.fromEntries(codes.map((k) => [`errors_${k}`, v2.errors[k]])));
    assert.ok(Object.values(v2Row).includes(0), 'a measured zero stays 0');
    const text = await r.call('/v1/cars', { token, body: { ...envelope(12), errors: { ...SAMPLE.errors, queue_tests: 'MARKER-VALUE-7' } } });
    assert.deepEqual([text.status, text.json.fields], [400, ['errors.queue_tests']]);
    assert.doesNotMatch(text.text, /MARKER-VALUE/);
    const early = await r.call('/v1/cars', { token, body: { ...V1_CAR, car_key: sha256('v1 with errors'), errors: SAMPLE.errors } });
    assert.deepEqual([early.status, early.json.fields], [400, ['"errors"']], 'v1 has no errors field');
    assert.equal(journal.rows[CARS].length, 2);
  } finally {
    await r.close();
  }
});

// protects: an additive change that breaks older clients, an older row without the columns the next version added, or a profile loosened
test('under the next version with a new field, list value and counts key: v1, v2 and the next cars are 202, the older rows null and 0 there; each is held to its own profile; one past it is 400 naming every supported', async () => {
  const [current, supported] = [FIELDS.v, [...FIELDS.supported]];
  await underNext(FIELDS, async () => {
    const journal = standIn({ carColumns: [...table(CARS), ...NEXT_COLUMNS] });
    const r = await start(journal);
    try {
      const token = await r.register();
      const send = async (body) => {
        const answer = await r.call('/v1/cars', { token, body });
        return [answer.status, answer.json.fields ?? null];
      };
      const next = asNext(V1_CAR, FIELDS);
      assert.deepEqual(await send(V1_CAR), [202, null]);
      assert.deepEqual(await send({ ...envelope(13), car_key: sha256('current') }), [202, null]);
      assert.deepEqual(await send({ ...next, car_key: sha256('next') }), [202, null]);
      const [v1Row, currentRow, nextRow] = journal.rows[CARS];
      assert.deepEqual([v1Row.v, v1Row.car_queue_seconds, v1Row.tests_verdicts_SKIPPED, v1Row.errors_other], [1, null, 0, null]);
      assert.deepEqual([currentRow.v, currentRow.car_queue_seconds, currentRow.tests_verdicts_SKIPPED, currentRow.errors_other], [current, null, 0, 0]);
      assert.deepEqual([nextRow.v, nextRow.car_queue_seconds, nextRow.tests_verdicts_SKIPPED, nextRow.car_developer_effort], [current + 1, 40, 1, 'turbo']);

      const v1 = (over) => ({ ...V1_CAR, car_key: sha256(JSON.stringify(over)), ...over });
      const { PASSED: _passed, ...noPassed } = V1_CAR.tests.verdicts;
      const { SKIPPED: _skipped, ...noSkipped } = next.tests.verdicts;
      assert.deepEqual(await send(v1({ car: { ...V1_CAR.car, developer_effort: 'turbo' } })), [400, ['car.developer_effort']]);
      assert.deepEqual(await send(v1({ car: { ...V1_CAR.car, queue_seconds: 40 } })), [400, ['car."queue_seconds"']]);
      assert.deepEqual(await send(v1({ tests: { ...V1_CAR.tests, verdicts: noPassed } })), [400, ['tests.verdicts.PASSED']]);
      assert.deepEqual(await send(v1({ tests: { ...V1_CAR.tests, verdicts: { ...V1_CAR.tests.verdicts, SKIPPED: 0 } } })), [400, ['tests.verdicts."SKIPPED"']]);
      assert.deepEqual(await send({ ...next, car_key: sha256('next short'), tests: { ...next.tests, verdicts: noSkipped } }), [400, ['tests.verdicts.SKIPPED']]);
      const past = await r.call('/v1/cars', { token, body: { ...V1_CAR, v: current + 2 } });
      assert.deepEqual([past.status, past.json], [400, { error: 'invalid', fields: ['v'], supported: [...supported, current + 1] }]);
      const reg = await r.call('/v1/register', { body: { ...V1_REGISTER, v: current + 2 } });
      assert.deepEqual([reg.status, reg.json], [400, { error: 'invalid', fields: ['v'], supported: [...supported, current + 1] }]);
      assert.equal((await r.call('/v1/register', { body: { ...V1_REGISTER, v: current + 1 } })).status, 201);
      assert.equal(journal.rows[CARS].length, 3);
    } finally {
      await r.close();
    }
  });
  assert.deepEqual([FIELDS.v, FIELDS.supported, FIELDS.lists.effort.includes('turbo')], [current, supported, false], 'the next version lived only in that test');
});

// protects: a receiver whose rows carry a column its own table file lacks, refused by BigQuery only in production
test('a car whose row carries a column the table lacks is not stored: the stand-in refuses it as BigQuery does', async () => {
  const journal = standIn({ carColumns: table(CARS).filter((c) => c.name !== 'car_files') });
  const r = await start(journal);
  try {
    const token = await r.register();
    assert.equal((await r.call('/v1/cars', { token, body: V1_CAR })).status, 503);
    assert.match(r.logs[0], /telemetry_cars: row 0 refused: .*no such field/);
    assert.deepEqual(journal.rows[CARS], []);
  } finally {
    await r.close();
  }
});

/** A copy of the five paths deploy.sh takes, run with stand-in git, gcloud and bq that log every call. */
function deployer() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'telemetry-deploy-204-'));
  const system = path.join(dir, 'system');
  for (const part of ['lib', 'quality', 'train', 'cloud-reviewer/lib/scrub.mjs', 'VERSION', 'settings.defaults.conf']) fs.cpSync(path.join(RT, part), path.join(system, part), { recursive: true });
  const bin = path.join(dir, 'bin');
  const image = path.join(dir, 'image', 'rational-trains');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'git'), '#!/usr/bin/env bash\ncase "$3" in rev-parse) echo abc1234 ;; status) [ -z "$DIRTY" ] || echo " M lib/config.mjs" ;; esac\n', { mode: 0o755 });
  const run = (args, { exists = false, env = {} } = {}) => {
    const log = path.join(dir, `calls-${crypto.randomUUID()}.log`);
    const logged = `printf '%s %s\\n' "$(basename "$0")" "$*" >> "${log}"\n`;
    fs.writeFileSync(path.join(bin, 'bq'), `#!/usr/bin/env bash\n${logged}[ "$2" != show ] || exit ${exists ? 0 : 1}\n`, { mode: 0o755 });
    fs.writeFileSync(
      path.join(bin, 'gcloud'),
      `#!/usr/bin/env bash
${logged}case "$1 $2 $3" in
  "iam service-accounts describe") exit ${exists ? 0 : 1} ;;
  "run services describe") echo https://rt-telemetry-abc123-ew.a.run.app ;;
  "run services get-iam-policy") echo allUsers ;;
  "run deploy rt-telemetry") prev=; for a in "$@"; do [ "$prev" != --source ] || { rm -rf "${image}"; mkdir -p "${path.dirname(image)}"; cp -R "$a" "${image}"; }; prev=$a; done ;;
esac
`,
      { mode: 0o755 },
    );
    const r = spawnSync('bash', [path.join(system, 'quality/telemetry/deploy.sh'), ...args], { env: { ...process.env, ...env, PATH: `${bin}:${process.env.PATH}` }, encoding: 'utf8', timeout: 60_000 });
    const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [];
    return { status: r.status, out: r.stdout, err: r.stderr, calls, of: (re) => calls.filter((c) => re.test(c)) };
  };
  return { run, image, dir };
}

const GRANTS = /add-iam-policy-binding|set-iam-policy|GRANT|domain-mappings|dns|workers|^bq .* query/;
const AT = ['--project', PROJECT, '--region', 'europe-west1'];

// protects: a deploy that grants roles, maps the domain or edits DNS by itself, or a service whose limit reads the wrong header
test('deploy.sh with stand-in gcloud and bq: the dataset, tables and service made; the grants and the front printed, none run', () => {
  const d = deployer();
  try {
    const first = d.run(AT);
    assert.equal(first.status, 0, first.err);
    assert.deepEqual(first.of(/ mk /), [
      `bq --project_id=${PROJECT} --location=EU mk --quiet --dataset --description Anonymous telemetry, taken in by rt-telemetry ${PROJECT}:rt_telemetry`,
      `bq --project_id=${PROJECT} mk --quiet --table ${PROJECT}:rt_telemetry.telemetry_installs ${path.join(d.dir, 'system/quality/telemetry/tables/telemetry_installs.json')}`,
      `bq --project_id=${PROJECT} mk --quiet --table ${PROJECT}:rt_telemetry.telemetry_cars ${path.join(d.dir, 'system/quality/telemetry/tables/telemetry_cars.json')}`,
    ]);
    assert.equal(first.of(/^gcloud iam service-accounts create rt-telemetry --project example-project /).length, 1);
    const [service] = first.of(/^gcloud run deploy /);
    for (const flag of ['--project example-project --region europe-west1', '--service-account rt-telemetry@example-project.iam.gserviceaccount.com', '--max-instances 1 --allow-unauthenticated', '--port 8080', '--labels rt-commit=abc1234', '--set-env-vars RT_GCP_PROJECT=example-project --args=--front=mapping ']) assert.ok(service.includes(flag), flag);
    assert.ok(!service.includes('--build-service-account'));
    assert.deepEqual(first.of(GRANTS), [], 'no grant, mapping or record is made');
    for (const line of [
      'bq query --project_id=example-project --location=EU --use_legacy_sql=false \'GRANT `roles/bigquery.dataEditor` ON SCHEMA `example-project.rt_telemetry` TO "serviceAccount:rt-telemetry@example-project.iam.gserviceaccount.com"\'',
      'gcloud projects add-iam-policy-binding example-project --member=serviceAccount:rt-telemetry@example-project.iam.gserviceaccount.com --role=roles/bigquery.jobUser --condition=None',
      'gcloud beta run domain-mappings create --service rt-telemetry --domain telemetry.rational.delivery --region europe-west1 --project example-project',
      'in the Cloudflare zone rational.delivery: CNAME telemetry -> ghs.googlehosted.com, DNS only (unproxied)',
    ]) assert.ok(first.out.includes(line), line);
    assert.doesNotMatch(first.out, /Worker/);

    const worker = d.run([...AT, '--front', 'worker', '--build-account', 'builder@example-project.iam.gserviceaccount.com'], { exists: true });
    assert.equal(worker.status, 0, worker.err);
    assert.deepEqual([worker.of(/ mk /), worker.of(/ create /)], [[], []], 'what is there is not made again');
    const updates = worker.of(/^bq .* update /);
    assert.deepEqual(updates, [INSTALLS, CARS].map((t) => `bq --project_id=${PROJECT} update --quiet --schema ${path.join(d.dir, `system/quality/telemetry/tables/${t}.json`)} ${PROJECT}:rt_telemetry.${t}`));
    assert.ok(worker.calls.indexOf(updates[1]) < worker.calls.findIndex((c) => c.startsWith('gcloud run deploy ')), 'the tables updated before the receiver that writes them');
    assert.deepEqual(first.of(/^bq .* update /), [], 'a table just made needs no update');
    const [behind] = worker.of(/^gcloud run deploy /);
    assert.ok(behind.includes(' --args=--front=worker ') && behind.includes('--build-service-account projects/example-project/serviceAccounts/builder@example-project.iam.gserviceaccount.com'), behind);
    assert.deepEqual(worker.of(GRANTS), []);
    assert.ok(worker.out.includes("the route telemetry.rational.delivery/* to a Worker that forwards each request, its headers unchanged, to https://rt-telemetry-abc123-ew.a.run.app"), worker.out);
    assert.ok(worker.out.includes("to.host = 'rt-telemetry-abc123-ew.a.run.app'"));
    assert.doesNotMatch(worker.out, /domain-mappings|ghs\.googlehosted/);

    for (const args of [[], ['--project', PROJECT], ['--region', 'europe-west1'], [...AT, '--front', 'proxy'], [...AT, '--zone']]) {
      const refused = d.run(args);
      assert.deepEqual([refused.status, refused.calls], [2, []], args.join(' '));
    }
    const dirty = d.run(AT, { env: { DIRTY: '1' } });
    assert.deepEqual([dirty.status, dirty.calls], [1, []]);
    assert.match(dirty.err, /uncommitted changes there: commit them first/);
  } finally {
    fs.rmSync(d.dir, { recursive: true, force: true });
  }
});

// protects: an image missing a file the receiver loads, or a receiver that needs gcloud, git or a checkout's names on Cloud Run
test("the image's tree alone serves, on the metadata server's token: a registration, a car, a lookup and health", async () => {
  const d = deployer();
  let child = null;
  try {
    assert.equal(d.run(AT).status, 0);
    const dockerfile = fs.readFileSync(path.join(d.image, 'Dockerfile'), 'utf8');
    assert.match(dockerfile, /^COPY \. \/opt\/rational-trains\/$/m);
    assert.match(dockerfile, /^ENTRYPOINT \["node", "\/opt\/rational-trains\/quality\/telemetry\/receiver\.mjs"\]$/m, "Cloud Run's --args follow the entrypoint");
    const cloud = path.join(d.dir, 'cloud.mjs');
    fs.writeFileSync(
      cloud,
      `const rows = [];
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u === 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token') return Response.json({ access_token: 'from-metadata' });
  if (init.headers?.Authorization !== 'Bearer from-metadata' || !u.startsWith('https://bigquery.googleapis.com/bigquery/v2/projects/${PROJECT}/')) return new Response('{}', { status: 403 });
  if (u.endsWith('/insertAll')) return rows.push(...JSON.parse(init.body).rows.map((r) => r.json)), Response.json({});
  const hash = JSON.parse(init.body).queryParameters[0].parameterValue.value;
  return Response.json({ jobComplete: true, schema: { fields: [{ name: 'n' }, { name: 'revoked' }] }, rows: [{ f: [{ v: String(rows.filter((r) => r.token_hash === hash).length) }, { v: null }] }] });
};
`,
    );
    const env = { HOME: process.env.HOME, PATH: path.dirname(process.execPath), K_SERVICE: 'rt-telemetry', RT_GCP_PROJECT: PROJECT };
    child = spawn(process.execPath, ['--import', cloud, path.join(d.image, 'quality/telemetry/receiver.mjs'), '--front=mapping', '--port', '0'], { env, cwd: d.dir });
    let said = '';
    child.stderr.on('data', (c) => (said += c));
    const port = await new Promise((resolve, reject) => {
      let out = '';
      child.stdout.on('data', (c) => {
        out += c;
        const m = out.match(/^telemetry receiver: listening on (\d+) behind the mapping front$/m);
        if (m) resolve(Number(m[1]));
      });
      child.on('exit', (code) => reject(new Error(`the receiver exited ${code}: ${said}`)));
    });
    const call = async (route, init = {}) => {
      const res = await fetch(`http://127.0.0.1:${port}${route}`, init);
      return { status: res.status, json: await res.json() };
    };
    const reg = await call('/v1/register', { method: 'POST', body: JSON.stringify(REGISTER) });
    assert.equal(reg.status, 201, said);
    const car = await call('/v1/cars', { method: 'POST', headers: { authorization: `Bearer ${reg.json.token}` }, body: JSON.stringify(envelope(1)) });
    assert.equal(car.status, 202, said);
    const stranger = await call('/v1/cars', { method: 'POST', headers: { authorization: `Bearer ${crypto.randomBytes(32).toString('base64url')}` }, body: JSON.stringify(envelope(2)) });
    assert.equal(stranger.status, 401, `a lookup answered by the table, not 503: ${said}`);
    assert.deepEqual(await call('/v1/health'), { status: 200, json: { ok: true, version: rtVersion(), supported: FIELDS.supported } });
    assert.equal(said, '');
  } finally {
    child?.kill();
    fs.rmSync(d.dir, { recursive: true, force: true });
  }
});
