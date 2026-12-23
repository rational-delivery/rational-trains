import '../../lib/test-names.mjs';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { CAR_ISSUE } from '../../lib/car-issue.mjs';
import { contextKey, ownProvenance, provenanceOf } from '../../lib/provenance.mjs';
import { envelope, validate } from '../../lib/result-file.mjs';
import { settingsContext, settingsDigest } from '../../lib/settings-digest.mjs';
import { loadSettings } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { readRuns, runRow, runSnapshot, syncGeminiRuns } from '../../quality/gemini-runs.mjs';
import { append, PROVENANCE_COLUMNS, REPO_COLUMN, SYSTEM_VERSION_COLUMN, SYSTEM_VERSION_TABLES, trainStateRow, writersColumns } from '../../quality/journal.mjs';
import { record } from '../../quality/record.mjs';
import { RUNNER_COLUMNS } from '../../quality/testRuns.mjs';
import { imageLayout } from './image-layout.mjs';

const AT = '2026-11-11T12:00:00.000Z';
const ROW = trainStateRow({ train: 962, state: 'running', from: 'ready', source: 'signal', recordedAt: AT, kind: 'standard', shortName: 'Provenance', version: '0.7.25' });
const ALL = ['event_id', REPO_COLUMN, SYSTEM_VERSION_COLUMN, ...PROVENANCE_COLUMNS];
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rt-939-'));

function warehouse(columns) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    const method = init.method ?? 'GET';
    calls.push({ method, url: u, body: init.body ?? null });
    if (method === 'POST' && u.endsWith('/insertAll')) return new Response('{}', { status: 200 });
    const table = /\/tables\/([^/?]+)$/.exec(u)?.[1];
    if (method === 'GET' && table && columns[table]) return new Response(JSON.stringify({ schema: { fields: columns[table].map((name) => ({ name, type: 'STRING', mode: 'NULLABLE' })) } }), { status: 200 });
    throw new Error(`unexpected request ${method} ${u}`);
  };
  const inserts = () => calls.filter((c) => c.url.endsWith('/insertAll'));
  return { fetchImpl, inserts, reads: () => calls.filter((c) => c.method === 'GET'), rows: (table) => inserts().filter((c) => c.url.includes(`/tables/${table}/`)).flatMap((c) => JSON.parse(c.body).rows.map((r) => r.json)) };
}

// protects: #939, a journal row that cannot say which Node, plugin or settings produced it
test('#939 every journal table carries the three nullable provenance columns, and no writer sends them', () => {
  const dir = path.join(systemRoot(), 'quality/schema');
  const tables = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  assert.equal(tables.length, SYSTEM_VERSION_TABLES.length);
  for (const file of tables) {
    const fields = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    for (const name of PROVENANCE_COLUMNS) {
      const col = fields.filter((f) => f.name === name);
      assert.deepEqual(col.map((c) => [c.type, c.mode]), [['STRING', 'NULLABLE']], `${file}: ${name}`);
      assert.match(col[0].description, /#939[\s\S]*NULL/, `${file}: ${name} says what NULL is`);
    }
    assert.deepEqual(fields.map((f) => f.name).filter((name) => name !== CAR_ISSUE && !(file === 'test_runs.json' && RUNNER_COLUMNS.includes(name)) && !(file === 'locked_tests.json' && name === 'none_cause')).slice(-3), PROVENANCE_COLUMNS, `${file}: appended, as setup.sh --tables adds them, before car_issue (#1995), test_runs' runner columns (#2168) and locked_tests' none_cause (#2598)`);
    assert.ok(!writersColumns(fields).some((c) => PROVENANCE_COLUMNS.includes(c)), file);
  }
  const base = { kind: 'car-result', repo: 'example-owner/example-repo', subject: { car: 939, pr: 1 }, producer: 'x', version: '0.7.25', now: new Date(AT) };
  const row = { event_id: 'e', recorded_at: AT, source: 'car-result', ts: AT, stage: 'handed_back', pr: 1 };
  assert.throws(() => envelope({ ...base, rows: { car_events: [{ ...row, node_version: '24.1.0' }] } }), /sets node_version, which the envelope carries/);
  const bare = envelope({ ...base, rows: { car_events: [row] } });
  assert.ok(!['plugin_version', 'node_version', 'settings_digest', 'settings'].some((k) => Object.hasOwn(bare, k)), 'none written unless given');
  const given = envelope({ ...base, rows: { car_events: [row] }, provenance: { node_version: '24.1.0', settings_digest: null } });
  assert.deepEqual([given.node_version, given.settings_digest, Object.hasOwn(given, 'plugin_version')], ['24.1.0', null, false]);
  assert.deepEqual(validate(given), []);
});

// protects: #939, a plugin version read from `claude plugin list` or a guess, and a digest of settings other than the process's own
test("#939 ownProvenance: the manifest under CLAUDE_PLUGIN_ROOT, this Node, and the digest of the process's own settings", () => {
  const root = tmp();
  fs.mkdirSync(path.join(root, '.claude-plugin'));
  fs.writeFileSync(path.join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'rational-trains', version: '0.7.25' }));
  const home = tmp();
  const settings = loadSettings({ env: { HOME: home, RT_TIME_ZONE: 'Europe/Berlin' }, root: null, repoRoot: tmp(), localDir: home, probes: { metadata: () => null, gcloud: () => null, gitRemote: () => null } });
  const own = ownProvenance({ env: { CLAUDE_PLUGIN_ROOT: root }, settings, withContext: true });
  assert.deepEqual(own, { plugin_version: '0.7.25', node_version: process.versions.node, settings_digest: settingsDigest(settingsContext(settings)), settings: settingsContext(settings) });
  for (const env of [{}, { CLAUDE_PLUGIN_ROOT: '${CLAUDE_PLUGIN_ROOT}' }, { CLAUDE_PLUGIN_ROOT: tmp() }]) assert.equal(ownProvenance({ env, settings }).plugin_version, null, JSON.stringify(env));
  assert.ok(!Object.hasOwn(ownProvenance({ env: {}, settings }), 'settings'), 'the context only when asked');
  assert.deepEqual(provenanceOf({ plugin_version: 'v1', node_version: '24.1.0', settings_digest: 'sha256:ab' }), { plugin_version: null, node_version: '24.1.0', settings_digest: null }, 'a carried value of another shape is NULL');
});

// protects: #939, a direct write whose rows say nothing of the process that wrote them
test('#939 a direct write carries its own three values where the table has the columns, from the read the version makes', async () => {
  const own = ownProvenance();
  assert.equal(own.node_version, process.versions.node);
  assert.equal(own.settings_digest, settingsDigest(settingsContext()));
  const w = warehouse({ trains: ALL, cars: ['pr', SYSTEM_VERSION_COLUMN] });
  await append('trains', [ROW], { token: 't', fetchImpl: w.fetchImpl, project: 'p-939', dataset: 'd', repo: null });
  await append('trains', [ROW], { token: 't', fetchImpl: w.fetchImpl, project: 'p-939', dataset: 'd', repo: null, provenance: { plugin_version: null, node_version: null, settings_digest: null } });
  await append('cars', [{ pr: 939, recorded_at: AT }], { token: 't', fetchImpl: w.fetchImpl, project: 'p-939', dataset: 'd', repo: null });
  await append('cars', [{ pr: 940, recorded_at: AT }], { token: 't', fetchImpl: w.fetchImpl, project: 'p-939', dataset: 'd', repo: null });
  const [mine, nulls] = w.rows('trains');
  for (const c of PROVENANCE_COLUMNS) assert.equal(mine[c], own[c] ?? undefined, c);
  assert.ok(!PROVENANCE_COLUMNS.some((c) => Object.hasOwn(nulls, c)), 'explicit NULLs stamp nothing');
  assert.ok(!w.rows('cars').some((r) => PROVENANCE_COLUMNS.some((c) => Object.hasOwn(r, c))), 'a table before setup.sh --tables: as before');
  assert.equal(w.reads().length, 2, 'no read of its own: one per table');
});

// protects: #939, a SQLite journal's rows stamped otherwise than BigQuery's writer stamps them
test('#939 the SQLite journal stamps the same three, and NULL where the writer is given none', () => {
  const home = tmp();
  const script = `
import { append, query, trainStateRow } from './quality/journal.mjs';
const row = (train) => trainStateRow({ train, state: 'running', source: 'signal', recordedAt: ${JSON.stringify(AT)} });
await append('trains', [row(9391)], { token: 'sqlite' });
await append('trains', [row(9392)], { token: 'sqlite', provenance: { plugin_version: null, node_version: '24.1.0', settings_digest: null } });
console.log(JSON.stringify(await query('SELECT train_issue, plugin_version, node_version, settings_digest FROM \`{{project}}.{{dataset}}.trains\` ORDER BY train_issue', { token: 'sqlite' })));
`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: systemRoot(), encoding: 'utf8', env: { ...process.env, HOME: home, RT_TEST_REAL_HOME: home, RT_GCP_PROJECT: 'none', RT_DEPLOYMENT: '', CLAUDE_PLUGIN_ROOT: '' } });
  assert.equal(r.status, 0, r.stderr);
  const [mine, given] = JSON.parse(r.stdout.trim().split('\n').at(-1));
  assert.deepEqual([mine.plugin_version, mine.node_version], [null, process.versions.node]);
  assert.match(mine.settings_digest, /^[0-9a-f]{16}$/);
  assert.deepEqual(given, { train_issue: '9392', plugin_version: null, node_version: '24.1.0', settings_digest: null });
});

// protects: #1020, a row's settings_digest naming a snapshot never written, when the write resolves the project by its probe
test('#1020 with RT_GCP_PROJECT unset, the project probed on the first write: the rows and the snapshot carry one digest', () => {
  const home = tmp();
  const answers = tmp();
  fs.writeFileSync(path.join(answers, 'gcloud.out'), 'p-stub-1020\n');
  const script = `
import { append, trainStateRow } from './quality/journal.mjs';
const rows = {};
const projects = new Set();
const fetchImpl = async (url, init = {}) => {
  const u = String(url);
  projects.add(/\\/projects\\/([^/]+)\\//.exec(u)?.[1]);
  const table = /\\/tables\\/([^/]+)/.exec(u)?.[1];
  if (u.endsWith('/insertAll')) {
    (rows[table] ??= []).push(...JSON.parse(init.body).rows.map((r) => r.json));
    return new Response('{}', { status: 200 });
  }
  return new Response(JSON.stringify({ schema: { fields: ${JSON.stringify(ALL.slice(1))}.map((name) => ({ name, type: 'STRING' })) } }), { status: 200 });
};
const row = (train) => trainStateRow({ train, state: 'running', source: 'signal', recordedAt: ${JSON.stringify(AT)} });
await append('trains', [row(10201)], { token: 't', fetchImpl, repo: null });
await append('trains', [row(10202)], { token: 't', fetchImpl, repo: null });
console.log(JSON.stringify({ projects: [...projects], rows }));
`;
  const env = { ...process.env, HOME: home, RT_TEST_REAL_HOME: home, RT_STUB_ANSWERS: answers, GCE_METADATA_HOST: '127.0.0.1:9', RT_QUALITY_OFF: '0', RT_DEPLOYMENT: '', CLAUDE_PLUGIN_ROOT: '' };
  delete env.RT_GCP_PROJECT;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: systemRoot(), encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  const { projects, rows } = JSON.parse(r.stdout.trim().split('\n').at(-1));
  assert.deepEqual(projects, ['p-stub-1020'], 'the project came from the probe');
  const digests = new Set(rows.trains.map((t) => t.settings_digest));
  assert.equal(digests.size, 1, 'one digest for every row of the process');
  assert.ok(rows.settings_snapshots?.length, 'a snapshot was written');
  assert.deepEqual([...new Set(rows.settings_snapshots.map((s) => s.digest))], [...digests], "the snapshot is the rows' digest");
});

const GEMINI = { kind: 'gemini-review', prLine: 'PR #939: x', head: 'b'.repeat(40), model: 'gemini-3.1-pro-preview', gate: 'PASS (no findings)', attempts: 1, costUsd: 0.5, seconds: 60 };
const SETTINGS_A = [{ key: 'ntfyToken', level: 'env', source: 'environment', set: true }, { key: 'timeZone', level: 'system', source: 'settings.defaults.conf', value: 'UTC' }];
const SETTINGS_B = [{ key: 'timeZone', level: 'env', source: 'environment', value: 'Europe/Berlin' }];
const imaged = (settings, version = '0.7.25') => ({ ...GEMINI, rt_version: version, node_version: '24.1.0', settings_digest: settingsDigest(settings), settings });
const logEntry = (execution, payload) => ({ timestamp: AT, labels: { 'run.googleapis.com/execution_name': execution }, jsonPayload: payload });

// protects: #939, a Gemini backfill stamping the collector's Node or settings on legacy runs, or losing a run's settings
test("#939 a Gemini row carries its payload's values, NULL without them; one write per producer context, its snapshot under its digest", async () => {
  const a = imaged(SETTINGS_A);
  assert.deepEqual(provenanceOf(a), { plugin_version: null, node_version: '24.1.0', settings_digest: settingsDigest(SETTINGS_A) });
  assert.deepEqual(runSnapshot(a, AT).map((r) => [r.digest, r.key, r.value, r.secret_set]), [[settingsDigest(SETTINGS_A), 'ntfyToken', null, true], [settingsDigest(SETTINGS_A), 'timeZone', 'UTC', null]]);
  assert.deepEqual(runSnapshot({ ...a, settings: [{ key: 'ntfyToken', level: 'env', source: 'environment', value: 'tk_leaked' }] }, AT), [], "a secret's value: no snapshot");
  assert.deepEqual(runSnapshot(GEMINI, AT), []);

  const logged = [logEntry('a1', a), logEntry('legacy', { ...GEMINI, rt_version: '0.7.24' }), logEntry('b1', imaged(SETTINGS_B)), logEntry('a2', imaged(SETTINGS_A)), logEntry('none', GEMINI)];
  const run = (_cmd, args) => JSON.stringify(args[2].includes('"gemini-review-start"') ? [] : logged);
  const w = warehouse({ gemini_runs: ['execution', REPO_COLUMN, ...ALL.slice(2)], settings_snapshots: ['digest', REPO_COLUMN, ...ALL.slice(2)] });
  const synced = await syncGeminiRuns({
    cloud: () => true,
    readImpl: (o) => readRuns({ ...o, run, cfg: { deployment: null, repo: 'example-owner/example-repo' } }),
    recordImpl: (tables, o) => record(tables, { ...o, token: 't', fetchImpl: w.fetchImpl, env: {} }),
  });
  assert.deepEqual(synced, { ok: true, runs: 5 });
  const runs = w.inserts().filter((c) => c.url.includes('/gemini_runs/')).map((c) => JSON.parse(c.body).rows.map((r) => [r.json.execution, r.json.rt_version ?? null, r.json.node_version ?? null, r.json.settings_digest ?? null]));
  assert.deepEqual(runs, [
    [['a1', '0.7.25', '24.1.0', settingsDigest(SETTINGS_A)], ['a2', '0.7.25', '24.1.0', settingsDigest(SETTINGS_A)]],
    [['legacy', '0.7.24', null, null]],
    [['b1', '0.7.25', '24.1.0', settingsDigest(SETTINGS_B)]],
    [['none', null, null, null]],
  ]);
  assert.deepEqual(w.rows('settings_snapshots').map((r) => [r.digest, r.key, r.settings_digest]), [
    [settingsDigest(SETTINGS_A), 'ntfyToken', settingsDigest(SETTINGS_A)],
    [settingsDigest(SETTINGS_A), 'timeZone', settingsDigest(SETTINGS_A)],
    [settingsDigest(SETTINGS_B), 'timeZone', settingsDigest(SETTINGS_B)],
  ], "each digest's snapshot once, stamped with its own producer's");
  assert.equal(contextKey(null, provenanceOf(null)), JSON.stringify([null, null, null, null]));

  const direct = warehouse({ gemini_runs: ALL.slice(1).concat('execution') });
  await record({ gemini_runs: [runRow({ execution: 'x', payload: GEMINI, recordedAt: AT })] }, { token: 't', fetchImpl: direct.fetchImpl, env: {}, version: '0.7.25', provenance: provenanceOf(GEMINI) });
  assert.equal(direct.rows('gemini_runs')[0].rt_version, '0.7.25', 'the columns are known: the version is stamped');
  assert.ok(!PROVENANCE_COLUMNS.some((c) => Object.hasOwn(direct.rows('gemini_runs')[0], c)), "the wait's row: NULL without them, never the collector's");
});

// protects: #1333, a Gemini sync or a producer's report writing its digest again on every run, or never after a failure
test('#1333 repeated Gemini syncs and reports write each digest once; a snapshot that failed is written by the next', async () => {
  const payload = imaged([{ key: 'timeZone', level: 'env', source: 'environment', value: 'Asia/Tokyo' }]);
  const w = warehouse({ gemini_runs: ['execution', REPO_COLUMN, ...ALL.slice(2)], settings_snapshots: ['digest', REPO_COLUMN, ...ALL.slice(2)] });
  let down = true;
  const fetchImpl = async (url, init = {}) => (down && String(url).includes('/settings_snapshots/insertAll') ? new Response('{"error":{"message":"backend"}}', { status: 500 }) : w.fetchImpl(url, init));
  const write = (tables, o) => record(tables, { ...o, token: 't', fetchImpl, env: {}, warn: () => {} });
  const runs = () => [{ row: runRow({ execution: 't1333', payload, recordedAt: AT }), version: '0.7.25', provenance: provenanceOf(payload), snapshot: runSnapshot(payload, AT) }];
  const sync = () => syncGeminiRuns({ cloud: () => true, readImpl: runs, recordImpl: write });
  assert.deepEqual(await sync(), { ok: true, runs: 1 });
  assert.equal(w.rows('settings_snapshots').length, 0, 'refused: nothing landed');
  down = false;
  await sync();
  await sync();
  await write({ settings_snapshots: runSnapshot(payload, AT) }, { version: '0.7.25', provenance: provenanceOf(payload) });
  assert.deepEqual(w.rows('settings_snapshots').map((r) => r.value), ['Asia/Tokyo'], 'written once, by the sync after the failure');
  assert.equal(w.rows('gemini_runs').length, 3, 'the runs themselves are not held back');
});

// protects: #939, an image whose verdict carries no Node or settings digest, or cannot load the module that reads them
test("#939 the image's own verdict names its Node, its settings digest and its settings, a secret as set only", () => {
  const image = imageLayout();
  const out = tmp();
  try {
    const p = spawnSync(process.execPath, [path.join(image.reviewer, 'review.mjs'), '--repo', out, '--base', 'b', '--head', 'h', '--out', out, '--harness', 'none'], { encoding: 'utf8', cwd: out, env: { ...process.env, NTFY_TOKEN: 'tk_image_secret' } });
    const verdict = JSON.parse(p.stdout.trim().split('\n').pop());
    assert.equal(verdict.node_version, process.versions.node);
    assert.match(verdict.settings_digest, /^[0-9a-f]{16}$/);
    assert.equal(verdict.settings_digest, settingsDigest(verdict.settings));
    assert.ok(!p.stdout.includes('tk_image_secret'), 'no secret value in the log line');
    assert.deepEqual(runSnapshot(verdict, AT).length, verdict.settings.length);
  } finally {
    image.done();
    fs.rmSync(out, { recursive: true, force: true });
  }
});
