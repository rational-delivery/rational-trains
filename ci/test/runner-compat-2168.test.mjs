// Imported first: the made-up names, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { copySystem } from './fixtures/product.mjs';
import { fakeTables } from './fixtures/bigquery-tables.mjs';
import { priceRuns, savedProvenance, writeBackfillFiles, writeBackfillRun } from '../../quality/backfill-test-runs.mjs';
import { journalTables, tableSchema } from '../../quality/sqlite-schema.mjs';
import { runRow, RUNNER_COLUMNS, wrapperRow } from '../../quality/testRuns.mjs';
import { LATE_COLUMNS, LATE_GROUPS, lateColumnsNamed, RUNNER_SINCE, rowsFor, testRunEnvelope, writesRunner, writeTestRun } from '../../quality/write-test-run.mjs';

const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const tmp = (/** @type {string} */ prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};

const [UNRELEASED, RELEASED] = ['0.8.5', RUNNER_SINCE];
const IMAGE_NODE = '20.99.0';
const RUN = '2026-12-14T09-00-00Z_feat-2168-x_abc1234_0a1b2c';
const NOW = new Date('2026-12-14T10:00:00.000Z');
const FELL = { runner: 'local', runnerLocation: 'box-1', fellBackFrom: 'image', fallbackReason: 'no docker or podman answers here' };
const where = (/** @type {Record<string, unknown>} */ r) => RUNNER_COLUMNS.map((c) => r[c] ?? null);

const BACK = { INT64: 'INTEGER', FLOAT64: 'FLOAT', BOOL: 'BOOLEAN' };
/** The journal as BigQuery's tables.get answers it, test_runs without `lacking`. @param {string[]} [lacking] */
const dataset = (lacking = []) =>
  Object.fromEntries(
    journalTables().map((t) => [t, { type: 'TABLE', schema: { fields: tableSchema(t).filter((f) => !(t === 'test_runs' && lacking.includes(f.name))).map(({ mode, ...f }) => ({ ...f, type: BACK[/** @type {keyof typeof BACK} */ (f.type)] ?? f.type, ...(mode && mode !== 'NULLABLE' ? { mode } : {}) })) } }]),
  );

/** insertAll as BigQuery answers it: a column its table lacks refused by name, or, with `unnamed`, once with no name. @param {ReturnType<typeof fakeTables>} fake */
function strict(fake, { unnamed = false } = {}) {
  /** @type {Record<string, Record<string, any>[]>} */
  const rows = {};
  let silent = unnamed;
  /** @param {RequestInfo | URL} input @param {RequestInit} [init] */
  const fetchImpl = async (input, init = {}) => {
    const into = /\/tables\/(\w+)\/insertAll$/.exec(String(input))?.[1];
    if (!into) return fake.fetchImpl(input, init);
    const sent = JSON.parse(String(init.body)).rows.map((/** @type {any} */ r) => r.json);
    const known = new Set(fake.tables[into].schema.fields.map((/** @type {any} */ f) => f.name));
    const unknown = sent.map((/** @type {Record<string, unknown>} */ row) => Object.keys(row).find((k) => !known.has(k)));
    if (into === 'test_runs' && silent) {
      silent = false;
      return Response.json({ insertErrors: [{ index: 0, errors: [{ reason: 'invalid', location: '', debugInfo: '', message: 'no such field.' }] }] });
    }
    if (unknown.some(Boolean)) return Response.json({ insertErrors: unknown.map((k, index) => ({ index, errors: [k ? { reason: 'invalid', location: k, debugInfo: '', message: `no such field: ${k}.` } : { reason: 'stopped', location: '', debugInfo: '', message: '' }] })) });
    (rows[into] ??= []).push(...sent);
    return Response.json({});
  };
  return { fetchImpl, rows };
}

/** A run's report folder, its summary `summary`. @param {Record<string, unknown>} summary */
function reportOf(summary) {
  const dir = tmp('rt-2168-report-');
  fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify({ kind: 'app-tests', verdict: 'PASSED', run: RUN, branch: 'feat/2168-x', commit: 'abc1234', ...summary }));
  return dir;
}
/** The wrapper's cache of a run. @param {Record<string, unknown>} more */
function cacheOf(more) {
  const file = path.join(tmp('rt-2168-cache-'), 'feat-2168-x.json');
  fs.writeFileSync(file, `${JSON.stringify({ commit: 'abc1234', branch: 'feat/2168-x', run: RUN, exit: 0, wallSeconds: 40, verdict: 'PASSED', ...more }, null, 2)}\n`);
  return file;
}

// protects: [2168-75edba] a new column a table not yet expanded refuses taking the whole run row with it
test('[2168-75edba] the runner columns are one late group: a refusal that names one drops them alone, one that names none drops every late column, the run written and the omission said', async () => {
  assert.ok(LATE_GROUPS.includes(RUNNER_COLUMNS));
  for (const column of RUNNER_COLUMNS) assert.deepEqual(lateColumnsNamed(`no such field: ${column}.`), [...RUNNER_COLUMNS]);
  for (const unnamed of [false, true]) {
    const fake = fakeTables(dataset(unnamed ? [] : [...RUNNER_COLUMNS]));
    const io = strict(fake, { unnamed });
    const cache = cacheOf({ ...FELL, nodeVersion: IMAGE_NODE, provisionSeconds: 3 });
    const before = fs.readFileSync(cache, 'utf8');
    const inbox = tmp('rt-2168-inbox-');
    const r = await writeTestRun({ cache, inbox: `folder:${inbox}` }, { token: 't', fetchImpl: io.fetchImpl, version: RELEASED });
    assert.equal(r.ok, true, r.error);
    const dropped = unnamed ? LATE_COLUMNS : RUNNER_COLUMNS;
    assert.match(String(r.schemaBehind), new RegExp(`^test_runs has no ${dropped.join(', ')} yet .*the run row went without them$`));
    const [row] = io.rows.test_runs;
    assert.deepEqual([row.run_id, row.verdict, row.wall_seconds, row.node_version], [RUN, 'PASSED', 40, IMAGE_NODE], 'the run, stamped with the Node it ran on through the retry');
    assert.deepEqual(dropped.filter((c) => Object.hasOwn(row, c)), [], 'without them');
    assert.equal(fs.readFileSync(cache, 'utf8'), before, 'the cache keeps everything');
    const [file] = fs.readdirSync(inbox).map((f) => JSON.parse(fs.readFileSync(path.join(inbox, f), 'utf8')));
    assert.deepEqual([where(file.rows.test_runs[0]), file.node_version], [where({ runner: 'local', runner_location: 'box-1', fell_back_from: 'image', fallback_reason: FELL.fallbackReason }), IMAGE_NODE], 'so does the result file');
  }
});

// protects: [2168-35d5df] a row stamped with the Node of the process that records or collects it, never the one its tests ran on
test("[2168-35d5df] the stored rows carry the run's own Node: an image's from its summary or cache, NULL where none says, never the recorder's or the collector's; a price row carries none", async () => {
  assert.notEqual(process.versions.node, IMAGE_NODE);
  const stored = async (/** @type {(fetchImpl: typeof fetch) => Promise<unknown>} */ write) => {
    const io = strict(fakeTables(dataset()));
    await write(io.fetchImpl);
    return io.rows.test_runs.map((r) => [r.source, r.node_version ?? null, r.plugin_version ?? null, r.settings_digest ?? null]);
  };
  const imaged = { ...FELL, runner: 'image', runnerLocation: 'docker 27.3.1', fellBackFrom: null, fallbackReason: null, nodeVersion: IMAGE_NODE };
  const [build] = await stored((fetchImpl) => writeTestRun({ report: reportOf(imaged) }, { token: 't', fetchImpl }));
  assert.deepEqual(build.slice(0, 2), ['build', IMAGE_NODE]);
  const [historical] = await stored((fetchImpl) => writeTestRun({ report: reportOf({}) }, { token: 't', fetchImpl }));
  assert.deepEqual(historical.slice(0, 2), ['build', null], 'a summary from before names no Node: NULL');
  const [wrapper] = await stored((fetchImpl) => writeTestRun({ cache: cacheOf({ nodeVersion: IMAGE_NODE }) }, { token: 't', fetchImpl }));
  assert.deepEqual(wrapper.slice(0, 2), ['wrapper', IMAGE_NODE]);
  const [lost] = await stored((fetchImpl) => writeTestRun({ cache: cacheOf({ verdict: undefined }) }, { token: 't', fetchImpl }));
  assert.deepEqual(lost.slice(0, 2), ['wrapper', null], 'a summary that never arrived: NULL');

  const summary = { verdict: 'PASSED', commit: 'abc1234', branch: 'feat/2168-x', buildId: 'b-1', ...imaged };
  const old = { verdict: 'PASSED', commit: 'abc1234', branch: 'feat/2168-x', buildId: 'b-1' };
  for (const [saved, node] of [[summary, IMAGE_NODE], [old, null]]) {
    const lacking = strict(fakeTables(dataset([...RUNNER_COLUMNS])));
    const r = await writeBackfillRun(runRow(saved, { runId: RUN, source: 'backfill', recordedAt: NOW.toISOString() }), { token: 't', fetchImpl: lacking.fetchImpl, provenance: savedProvenance(saved) });
    assert.equal(r.n, 1);
    const [row] = lacking.rows.test_runs;
    assert.deepEqual([row.source, row.node_version ?? null, row.plugin_version ?? null, row.settings_digest ?? null], ['backfill', node, null, null], 'the saved summary\'s, through the retry, never the collector\'s');
  }
  for (const [saved, node] of [[summary, IMAGE_NODE], [old, null]]) {
    const io = strict(fakeTables(dataset()));
    const files = [{ run_id: RUN, recorded_at: NOW.toISOString(), source: 'backfill', started_at: '2026-12-14T09:00:00Z', commit: 'abc1234', path: 'a.test.js', status: 'passed', seconds: 0.1, tests: 1, tests_failed: 0, tests_skipped: 0 }];
    assert.equal(await writeBackfillFiles(files, saved, { token: 't', fetchImpl: io.fetchImpl }), 1);
    assert.deepEqual(io.rows.test_files.map((r) => [r.node_version ?? null, r.plugin_version ?? null]), [[node, null]], "its file rows the saved run's too");
  }
  const prices = await stored((fetchImpl) => priceRuns([{ run_id: RUN, build_id: 'b-1', verdict: 'PASSED' }], { describe: () => '2026-12-14T09:00:00Z 2026-12-14T09:00:05Z 2026-12-14T09:01:05Z\tE2_HIGHCPU_8', token: 't', fetchImpl }));
  assert.deepEqual(prices, [['backfill', null, null, null]], 'a price alone invents no provenance');
});

const RECORDED = '2026-12-14T09:05:00.000Z';
/** The rows a producer of `version` makes of a run on the host after its image fell through. @param {string} version */
const producedBy = (version) => {
  const rows = rowsFor({ cache: cacheOf({ ...FELL, nodeVersion: IMAGE_NODE }), recordedAt: RECORDED }, { version });
  return testRunEnvelope(rows, { repo: REPO, now: NOW, version });
};

/** The station installed at 0.8.5 as it reads a file: its own copy, whose schema has no runner column. */
function installedReader() {
  const dir = copySystem(path.join(tmp('rt-2168-reader-'), 'rational-trains'), { tests: false });
  const schema = path.join(dir, 'quality/schema/test_runs.json');
  fs.writeFileSync(schema, JSON.stringify(JSON.parse(fs.readFileSync(schema, 'utf8')).filter((/** @type {{ name: string }} */ f) => !RUNNER_COLUMNS.includes(f.name)), null, 2));
  fs.writeFileSync(path.join(dir, 'VERSION'), `${UNRELEASED}\n`);
  const script = `const r = await import(${JSON.stringify(path.join(dir, 'lib/result-file.mjs'))});
const up = r.upgrade(JSON.parse((await import('node:fs')).readFileSync(process.argv[1], 'utf8')));
console.log(JSON.stringify({ ahead: up.ahead, dropped: up.dropped, problems: r.validate(up.file), runs: up.file.rows.test_runs }));`;
  return (/** @type {unknown} */ file) => {
    const at = path.join(tmp('rt-2168-file-'), 'test-run.json');
    fs.writeFileSync(at, JSON.stringify(file));
    const out = spawnSync(process.execPath, ['--input-type=module', '-e', script, at], { encoding: 'utf8' });
    assert.equal(out.status, 0, out.stderr);
    return JSON.parse(out.stdout.trim().split('\n').at(-1) ?? 'null');
  };
}

// protects: [2168-75edba] an unreleased producer whose result files the installed station refuses, or a released one an older station cannot read
test('[2168-75edba] the result file carries the runner from 0.8.6: an unreleased producer\'s is read whole by its installed station, a released one\'s by the release before it with the columns dropped and named', () => {
  assert.deepEqual([writesRunner(UNRELEASED), writesRunner(RELEASED), writesRunner('0.9.0'), writesRunner(null), writesRunner('0.8')], [false, true, true, false, false]);
  const read = installedReader();
  const unreleased = producedBy(UNRELEASED);
  assert.deepEqual(RUNNER_COLUMNS.filter((c) => Object.hasOwn(unreleased.rows.test_runs[0], c)), [], 'no runner column before the release that ships them');
  assert.equal(unreleased.node_version, IMAGE_NODE, 'its Node is the envelope\'s whatever the version');
  assert.deepEqual(read(unreleased), { ahead: [], dropped: [], problems: [], runs: unreleased.rows.test_runs });
  assert.deepEqual(where(wrapperRow({ run: RUN, exit: 0, ...FELL })), ['local', 'box-1', 'image', FELL.fallbackReason], 'the cache keeps them');

  const released = producedBy(RELEASED);
  assert.deepEqual(where(released.rows.test_runs[0]), ['local', 'box-1', 'image', FELL.fallbackReason]);
  const older = read(released);
  assert.deepEqual([older.ahead, older.problems], [RUNNER_COLUMNS.map((c) => `test_runs.${c}`), []], 'dropped, named, and the rest taken');
  assert.deepEqual(older.runs[0].verdict, 'PASSED');
  assert.ok(read({ ...released, rt_version: UNRELEASED }).problems.some((p) => p === 'rows.test_runs[0] has runner, not a column of test_runs'), 'an ungated file of its own version is refused: the reason for the gate');
});
