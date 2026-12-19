import '../../lib/test-names.mjs';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { rtVersion } from '../../lib/version.mjs';
import { readRuns, runRow, runVersion, syncGeminiRuns } from '../../quality/gemini-runs.mjs';
import { append, ID_OF, REPO_COLUMN, SYSTEM_VERSION_COLUMN, SYSTEM_VERSION_TABLES, trainStateRow, writersColumns } from '../../quality/journal.mjs';
import { record } from '../../quality/record.mjs';
import { CONTEXT, copies, imageLayout } from './image-layout.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';

const root = productRoot();
const schemaDir = path.join(systemRoot(), 'quality/schema');
const AT = '2026-10-29T12:00:00.000Z';
const ROW = trainStateRow({ train: 1751, state: 'running', from: 'ready', source: 'signal', recordedAt: AT, kind: 'standard', shortName: 'System Version', version: '0.5.37' });
const CAR = { pr: 1990, car_issue: 1749, recorded_at: AT };

const bodyBefore = (table, rows) => JSON.stringify({ skipInvalidRows: false, ignoreUnknownValues: false, rows: rows.map((json) => ({ insertId: ID_OF[table](json), json })) });

// A table's schema comes from `columns` (missing: a 404), `schemaStatus` fails the read, `schemaThrows` the connection.
function warehouse({ columns = {}, schemaStatus = 200, schemaThrows = false } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    const method = init.method ?? 'GET';
    calls.push({ method, url: u, body: init.body ?? null });
    if (method === 'POST' && u.endsWith('/insertAll')) return new Response('{}', { status: 200 });
    const table = /\/tables\/([^/?]+)$/.exec(u)?.[1];
    if (method === 'GET' && table) {
      if (schemaThrows) throw new TypeError('fetch failed');
      if (schemaStatus !== 200) return new Response('{"error":{"message":"Access Denied"}}', { status: schemaStatus });
      if (!columns[table]) return new Response(`{"error":{"message":"Not found: Table ${table}"}}`, { status: 404 });
      return new Response(JSON.stringify({ schema: { fields: columns[table].map((name) => ({ name, type: 'STRING', mode: 'NULLABLE' })) } }), { status: 200 });
    }
    throw new Error(`unexpected request ${method} ${u}`);
  };
  return { calls, fetchImpl, inserts: () => calls.filter((c) => c.url.endsWith('/insertAll')), reads: () => calls.filter((c) => c.method === 'GET') };
}

const sentRow = (call) => JSON.parse(call.body).rows[0];

// protects: #937, a journal table whose rows say nothing of the system version that wrote them
test('#1749 #937 every journal table carries the nullable rt_version, and the writer stamps every one', () => {
  const carrying = [];
  const files = fs.readdirSync(schemaDir).filter((f) => f.endsWith('.json'));
  for (const file of files) {
    const columns = JSON.parse(fs.readFileSync(path.join(schemaDir, file), 'utf8'));
    const col = columns.filter((c) => c.name === SYSTEM_VERSION_COLUMN);
    assert.equal(col.length, 1, `${file}: one ${SYSTEM_VERSION_COLUMN}`);
    carrying.push(file.replace(/\.json$/, ''));
    assert.deepEqual([col[0].type, col[0].mode], ['STRING', 'NULLABLE'], `${file}: a nullable string`);
    assert.match(col[0].description, /#1749[\s\S]*NULL/, `${file}: says what NULL is`);
    assert.ok(!writersColumns(columns).includes(SYSTEM_VERSION_COLUMN), `${file}: no writer sends it`);
  }
  assert.deepEqual([...SYSTEM_VERSION_TABLES].sort(), carrying.sort());
});

test('#1749 a table with the column: every row stamped with rtVersion(), the schema read once', async () => {
  const version = rtVersion();
  assert.match(version ?? '', /^\d+\.\d+\.\d+(?:\.[1-9]\d*)?$/, 'rational-trains/VERSION is readable here');
  const w = warehouse({ columns: { trains: ['event_id', REPO_COLUMN, SYSTEM_VERSION_COLUMN], cars: ['pr', SYSTEM_VERSION_COLUMN] } });
  await append('trains', [ROW], { token: 't', fetchImpl: w.fetchImpl, project: 'p-has', dataset: 'd', repo: null });
  await append('trains', [ROW, ROW], { token: 't', fetchImpl: w.fetchImpl, project: 'p-has', dataset: 'd', repo: null });
  await append('cars', [CAR], { token: 't', fetchImpl: w.fetchImpl, project: 'p-has', dataset: 'd', repo: null, version: '9.8.7' });
  assert.deepEqual(
    w.reads().map((c) => c.url.replace(/^.*\/projects\//, '')),
    ['p-has/datasets/d/tables/trains', 'p-has/datasets/d/tables/cars'],
    'one schema read per table in a process',
  );
  const [first, second, car] = w.inserts();
  assert.deepEqual(sentRow(first), { insertId: ID_OF.trains(ROW), json: { ...ROW, [SYSTEM_VERSION_COLUMN]: version } });
  assert.equal(JSON.parse(second.body).rows.length, 2);
  for (const r of JSON.parse(second.body).rows) assert.equal(r.json[SYSTEM_VERSION_COLUMN], version);
  assert.deepEqual(sentRow(car).json, { ...CAR, [SYSTEM_VERSION_COLUMN]: '9.8.7' }, 'a given version is the one stamped');
  assert.ok(!Object.hasOwn(ROW, SYSTEM_VERSION_COLUMN), "the writer's row is not changed");
});

test('#1749 a table without the column: written exactly as before, and stamped once setup.sh adds it', async () => {
  const columns = { trains: ['event_id', REPO_COLUMN] };
  const w = warehouse({ columns });
  await append('trains', [ROW], { token: 't', fetchImpl: w.fetchImpl, project: 'p-without', dataset: 'd', repo: null });
  assert.equal(w.inserts()[0].body, bodyBefore('trains', [ROW]));
  columns.trains.push(SYSTEM_VERSION_COLUMN);
  await append('trains', [ROW], { token: 't', fetchImpl: w.fetchImpl, project: 'p-without', dataset: 'd', repo: null });
  assert.equal(sentRow(w.inserts()[1]).json[SYSTEM_VERSION_COLUMN], rtVersion(), 'read again, and stamped');
  assert.equal(w.reads().length, 2);

  for (const [label, stand] of [
    ['no such table', warehouse()],
    ['a refused read', warehouse({ columns: { trains: [SYSTEM_VERSION_COLUMN] }, schemaStatus: 403 })],
    ['a failed connection', warehouse({ columns: { trains: [SYSTEM_VERSION_COLUMN] }, schemaThrows: true })],
  ]) {
    assert.equal(await append('trains', [ROW], { token: 't', fetchImpl: stand.fetchImpl, project: `p-${label}`, dataset: 'd', repo: null }), 1, label);
    assert.equal(stand.inserts()[0].body, bodyBefore('trains', [ROW]), label);
  }

  const usage = { read_id: 'r1', recorded_at: AT };
  const before = warehouse({ columns: { usage_reads: ['read_id'] } });
  await append('usage_reads', [usage], { token: 't', fetchImpl: before.fetchImpl, project: 'p-usage-before', dataset: 'd', repo: null });
  assert.equal(before.inserts()[0].body, bodyBefore('usage_reads', [usage]), 'a table stamped since #937, before its column: as before');
  const after = warehouse({ columns: { usage_reads: ['read_id', SYSTEM_VERSION_COLUMN] } });
  await append('usage_reads', [usage], { token: 't', fetchImpl: after.fetchImpl, project: 'p-usage-after', dataset: 'd', repo: null });
  assert.equal(sentRow(after.inserts()[0]).json[SYSTEM_VERSION_COLUMN], rtVersion());
});

test('#1749 no VERSION: nothing stamped, nothing read, a null rt_version left out', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1749-'));
  try {
    assert.equal(rtVersion(path.join(dir, 'VERSION')), null, 'missing');
    fs.writeFileSync(path.join(dir, 'VERSION'), 'v0.1\n');
    assert.equal(rtVersion(path.join(dir, 'VERSION')), null, 'not semver');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const w = warehouse({ columns: { trains: ['event_id', SYSTEM_VERSION_COLUMN] } });
  await append('trains', [ROW], { token: 't', fetchImpl: w.fetchImpl, project: 'p-none', dataset: 'd', repo: null, version: null });
  await append('trains', [{ ...ROW, [SYSTEM_VERSION_COLUMN]: null }], { token: 't', fetchImpl: w.fetchImpl, project: 'p-none', dataset: 'd', repo: null, version: null });
  assert.equal(w.reads().length, 0);
  for (const c of w.inserts()) assert.equal(c.body, bodyBefore('trains', [ROW]));
});

test('#1749 with a deployment: repo and rt_version from one read, and only repo refuses', async () => {
  const OTHER = 'example-owner/rational-delivery';
  const both = warehouse({ columns: { trains: ['event_id', REPO_COLUMN, SYSTEM_VERSION_COLUMN] } });
  await append('trains', [ROW], { token: 't', fetchImpl: both.fetchImpl, project: 'p-dep', dataset: 'd', repo: OTHER, version: '1.2.3' });
  assert.equal(both.reads().length, 1);
  assert.deepEqual(sentRow(both.inserts()[0]).json, { ...ROW, [REPO_COLUMN]: OTHER, [SYSTEM_VERSION_COLUMN]: '1.2.3' });
  const repoOnly = warehouse({ columns: { trains: ['event_id', REPO_COLUMN] } });
  await append('trains', [ROW], { token: 't', fetchImpl: repoOnly.fetchImpl, project: 'p-dep-old', dataset: 'd', repo: OTHER, version: '1.2.3' });
  assert.deepEqual(sentRow(repoOnly.inserts()[0]).json, { ...ROW, [REPO_COLUMN]: OTHER });
  const denied = warehouse({ columns: { trains: [REPO_COLUMN, SYSTEM_VERSION_COLUMN] }, schemaStatus: 403 });
  await assert.rejects(append('trains', [ROW], { token: 't', fetchImpl: denied.fetchImpl, project: 'p-dep-denied', dataset: 'd', repo: OTHER, version: '1.2.3' }), /its schema could not be read \(403/);
  assert.equal(denied.inserts().length, 0);
});

const GEMINI = { kind: 'gemini-review', prLine: 'PR #937: x', head: 'a'.repeat(40), model: 'gemini-3.1-pro-preview', gate: 'PASS (no findings)', attempts: 1, costUsd: 0.5, seconds: 60 };
const logEntry = (execution, payload) => ({ timestamp: AT, labels: { 'run.googleapis.com/execution_name': execution }, jsonPayload: payload });

// protects: #937, a Gemini run credited with the version of the process that collected it instead of the image that ran it
test("#937 a Gemini row carries its verdict's version, NULL where the verdict names none, never the collector's", async () => {
  assert.deepEqual([runVersion({ rt_version: '0.7.25' }), runVersion({}), runVersion({ rt_version: 'v1' }), runVersion(null)], ['0.7.25', null, null, null]);
  const own = '0.0.1';
  assert.notEqual(rtVersion(), own);
  const w = warehouse({ columns: { gemini_runs: ['execution', REPO_COLUMN, SYSTEM_VERSION_COLUMN] } });
  const write = (tables, o) => record(tables, { ...o, token: 't', fetchImpl: w.fetchImpl, env: {} });
  const row = (execution) => runRow({ execution, payload: GEMINI, recordedAt: AT });
  await write({ gemini_runs: [row('one')] }, { version: runVersion({ ...GEMINI, rt_version: own }) });
  await write({ gemini_runs: [row('none')] }, { version: runVersion(GEMINI) });
  const [stamped, unknown] = w.inserts().map(sentRow);
  assert.equal(stamped.json[SYSTEM_VERSION_COLUMN], own);
  assert.ok(!Object.hasOwn(unknown.json, SYSTEM_VERSION_COLUMN), 'no version: the column left NULL');

  const logged = [logEntry('a', { ...GEMINI, rt_version: '0.7.25' }), logEntry('b', GEMINI), logEntry('c', { ...GEMINI, rt_version: '0.7.25' })];
  const run = (cmd, args) => JSON.stringify(args[2].includes('"gemini-review-start"') ? [] : logged);
  const backfill = warehouse({ columns: { gemini_runs: ['execution', REPO_COLUMN, SYSTEM_VERSION_COLUMN] } });
  const synced = await syncGeminiRuns({
    cloud: () => true,
    readImpl: (o) => readRuns({ ...o, run, cfg: { deployment: null, repo: 'example-owner/example-repo' } }),
    recordImpl: (tables, o) => record(tables, { ...o, token: 't', fetchImpl: backfill.fetchImpl, env: {} }),
  });
  assert.deepEqual(synced, { ok: true, runs: 3 });
  const requests = backfill.inserts().map((c) => JSON.parse(c.body).rows.map((r) => [r.json.execution, r.json[SYSTEM_VERSION_COLUMN] ?? null]));
  assert.deepEqual(requests, [[['a', '0.7.25'], ['c', '0.7.25']], [['b', null]]], 'one write per version');
});

// protects: #937, an image whose verdicts carry no version because VERSION was never copied, or was deployed uncommitted
test("#937 the image's own verdict names its VERSION, and deploy.sh guards every file the image copies", () => {
  const image = imageLayout();
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-937-'));
  try {
    const p = spawnSync(process.execPath, [path.join(image.reviewer, 'review.mjs'), '--repo', out, '--base', 'b', '--head', 'h', '--out', out, '--harness', 'none'], { encoding: 'utf8', cwd: out });
    const verdict = JSON.parse(p.stdout.trim().split('\n').pop());
    assert.match(verdict.gate, /^FAIL \(--harness/);
    assert.equal(verdict.rt_version, rtVersion());
    assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'result.json'), 'utf8')).rt_version, rtVersion());
  } finally {
    image.done();
    fs.rmSync(out, { recursive: true, force: true });
  }
  const deploy = fs.readFileSync(path.join(CONTEXT, 'cloud-reviewer', 'deploy.sh'), 'utf8');
  const guarded = [...(/^image_paths=\((.*)\)$/m.exec(deploy)?.[1] ?? '').matchAll(/"\$rt\/([^"]+)"/g)].map((m) => m[1]);
  for (const src of copies().flatMap((c) => c.from)) assert.ok(guarded.some((g) => src === g || src.startsWith(`${g}/`)), `deploy.sh's clean-tree guard leaves out ${src}, which the image copies`);
});
