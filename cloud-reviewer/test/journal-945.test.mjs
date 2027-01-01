// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { spawnSync } from 'node:child_process';

import { openDatabase } from '../../lib/sqlite.mjs';
import { TEST_REAL_HOME } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { append, eventId, ID_OF, manualStepRow, pullReady, pullSource, repoStamp, trainEventRow, trainState, trainStateRow, TRAIN_STATES, writersColumns } from '../../quality/journal.mjs';
import { ensureTables, NOT_PULLED, pulledTables } from '../../quality/sqlite-schema.mjs';
import { record } from '../../quality/record.mjs';
import { carPrs, checkJournal, gateGaps, journalSection, MERGED_LIMIT, prGaps, prRowsSql, stateGap } from '../../quality/journal-check.mjs';
import { VIEWS } from '../../quality/journal-install.mjs';
import { COSTS_CASE, TRAIN_STATE_CASE, TRAINS_RECORDED_CASE, TRAIN_RECORDED_COLUMNS, WHOLE_TRAIN_WANT, costsSql, reviewersSql, trainStatesSql, trainStatesWant, trainsRecordedWant, trainsSql, trainsUnchangedSql } from '../../quality/check-views.mjs';
import { runStats, trainRows, trainRun } from '../../quality/train-reviews.mjs';
import { FIELDS, journalState, run as runSignal, setState, STATES } from '../../train/signal.mjs';
import { renderTrainReport } from '../car-report.mjs';
import { productRoot, systemPrefix } from '../../lib/system-root.mjs';
import { issueSaid } from '../../ci/test/fixtures/issue-gh.mjs';

const root = productRoot();
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const quality = (file) => read(path.join(systemPrefix(), 'quality', file));
const schema = (name) => JSON.parse(quality(`schema/${name}.json`));
const AT = '2026-10-15T12:00:00.000Z';

function sources(dirs, ext = /\.(mjs|js|m?ts|sh)$/, base = root) {
  const out = [];
  const walk = (dir) => {
    if (!fs.existsSync(path.join(base, dir))) return;
    for (const e of fs.readdirSync(path.join(base, dir), { withFileTypes: true })) {
      const rel = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name === 'node_modules' || e.name === 'test' || e.name === 'fixtures') continue;
        walk(rel);
      } else if (ext.test(e.name)) out.push(rel);
    }
  };
  for (const d of dirs) walk(d);
  return out;
}
const importers = (files, adapter, base = root) => files.filter((f) => new RegExp(`from ['"][./]*(?:[\\w-]+/)*${adapter}\\.mjs['"]`).test(fs.readFileSync(path.join(base, f), 'utf8')));

test('one seam: journal.mjs alone imports the adapter, and nothing else names BigQuery', () => {
  const files = sources([systemPrefix(), 'tools', 'services']);
  assert.ok(files.length > 50, 'the walk found the tools');
  for (const adapter of ['bigquery', 'sqlite-journal']) {
    // #217: the fixture journal opens its own ':memory:' database, never the store.
    const fixture = adapter === 'sqlite-journal' ? [`${systemPrefix()}quality/check-views/sqlite.mjs`] : [];
    assert.deepEqual(importers(files, adapter).sort(), [...fixture, `${systemPrefix()}quality/journal.mjs`].sort(), adapter);
  }
  const rest = sources([systemPrefix(), 'tools']).filter((f) => read(f).includes('bigquery.googleapis.com'));
  assert.deepEqual(rest, [`${systemPrefix()}quality/bigquery.mjs`]);
  const cli = sources([systemPrefix(), 'tools'], /\.sh$/).filter((f) => /(^|[\s;|&(])bq\s/m.test(read(f)));
  // The receiver's deploy makes its own dataset, never the journal's: rt#204
  assert.deepEqual(cli.sort(), [`${systemPrefix()}quality/setup.sh`, `${systemPrefix()}quality/telemetry/deploy.sh`]);
  const seam = quality('journal.mjs');
  for (const name of ['append', 'appendRows', 'query','dryRun', 'eventId', 'trainState', 'writeStore', 'readStore', 'readToken', 'pullReady', 'tableMeta', 'putTable', 'patchFields', 'sqliteTables']) assert.match(seam, new RegExp(`export (async )?function ${name}\\(`));
  assert.match(seam, /export \{ journalToken as gcloudToken, metadataToken \}/);
});

test('one seam: a .ts file that imports the adapter is named', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-journal-seam-'));
  try {
    fs.mkdirSync(path.join(dir, 'train'));
    fs.writeFileSync(path.join(dir, 'train/rows.ts'), "import { insertAll } from '../quality/bigquery.mjs';\nexport const rows: number = insertAll.length;\n");
    assert.deepEqual(importers(sources(['train'], undefined, dir), 'bigquery', dir), ['train/rows.ts']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('append: each row with its insertId; the train journal keyed by what happened, not when', async () => {
  const sent = [];
  const fetchImpl = async (url, init) => {
    sent.push([String(url).replace(/^.*\/tables\//, ''), JSON.parse(init.body).rows]);
    return new Response('{}', { status: 200 });
  };
  const row = trainStateRow({ train: 940, state: 'running', from: 'ready', source: 'signal', recordedAt: AT, kind: 'cart', shortName: 'One Journal', version: '0.5.18' });
  assert.equal(await append('trains', [row], { token: 't', fetchImpl }), 1);
  assert.deepEqual(sent[0][0], 'trains/insertAll');
  assert.equal(sent[0][1][0].insertId, `940:state:running:${AT}`);
  assert.equal(trainStateRow({ train: 940, state: 'running', source: 'signal', recordedAt: '2026-10-15T13:00:00Z' }).event_id, row.event_id);
  const back = trainStateRow({ train: 940, state: 'draft', from: 'ready', forced: true, source: 'signal', recordedAt: AT });
  assert.equal(back.event_id, `940:state:draft:forced:${AT}`);
  assert.equal(back.forced, true);
  assert.deepEqual(Object.keys(row).sort(), writersColumns(schema('trains')).sort(), 'the row is the schema, column for column');
  assert.deepEqual(Object.keys(manualStepRow({ train: 940, step: '940:manual:2', status: 'open', source: 's', recordedAt: AT })).sort(), writersColumns(schema('manual_steps')).sort());
  assert.deepEqual(Object.keys(trainEventRow({ train: 940, stage: 'lease_released', key: 'lane-1:947', ts: AT, source: 's', recordedAt: AT })).sort(), writersColumns(schema('train_events')).sort());
  assert.equal(manualStepRow({ train: 940, step: '940:manual:2', status: 'done', source: 's', recordedAt: AT }).event_id, '940:manual:2:done');
  assert.throws(() => eventId(940, '', 'x'), /empty part/);
  assert.throws(() => eventId(940, null), /empty part/);
  assert.throws(() => trainStateRow({ train: 940, state: 'paused', source: 's' }), /not a train state/);
  assert.throws(() => trainStateRow({ train: 0, state: 'ready', source: 's' }), /issue number/);
  await assert.rejects(append('no_such_table', [{}], { token: 't', fetchImpl }), /no such table here: no_such_table/);
  // The insertIds the writers had before the seam are kept: a retried request still collapses.
  assert.equal(ID_OF.review_runs({ pr: 1, head: 'h', reviewer: 'sonnet', recorded_at: 't' }), '1:h:sonnet:t');
  assert.equal(ID_OF.test_files({ run_id: 'r', path: 'a.test.js', source: 'cloud-test' }), 'r:a.test.js:cloud-test');
  assert.equal(ID_OF.review_runs({ pr: null, head: 'h', reviewer: 'codex', recorded_at: 't', train_run_at: 'u' }), 'null:h:codex:t:u');
});

/**
 * The board's answers for setState's stand-ins: the three calls that put an issue on the board; null for any other.
 * @param {string} q
 */
const boardAnswer = (q) => {
  if (q.includes('addProjectV2ItemById')) return JSON.stringify({ data: { addProjectV2ItemById: { item: { id: 'item-940' } } } });
  if (q.includes('fields(first: 100)')) return JSON.stringify({ data: { node: { fields: { nodes: [{ id: FIELDS['Train state'], name: 'Train state', options: STATES.map((n) => ({ id: `ts-${n}`, name: n })) }] } } } });
  if (q.includes('updateProjectV2ItemFieldValue')) return '{}';
  return null;
};

const APPEND_ROWS = 'export async function appendRows(';

/** @param {string} seam */
function assertNoReadBack(seam) {
  const from = seam.indexOf(APPEND_ROWS);
  if (from < 0) throw new Error(`no \`${APPEND_ROWS}\` in the seam: the guard has no body to read`);
  const to = seam.indexOf('\nexport ', from + APPEND_ROWS.length);
  if (to < 0) throw new Error(`no top-level export after \`${APPEND_ROWS}\`: the guard cannot tell where its body ends`);
  assert.doesNotMatch(seam.slice(from, to), /(?:query|dryrun)\(/i);
}

test('a writer never reads back: record() and setState() only ever stream', async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(String(url));
    if (String(url).includes('/queries')) throw new Error('a writer read the journal');
    return new Response('{}', { status: 200 });
  };
  const write = (tables) => record(tables, { token: 't', fetchImpl, env: {}, warn: () => {} });
  const body = ['**Kind:** cart', '**Short name:** One Journal', '**Version:** 0.5.18. The train branch is `train/0.5.18`.', '**State:** ready', '', '## Goal'].join('\n');
  const log = [];
  const gh = (args, input) => {
    const q = (args.find((a) => a.startsWith('query=')) ?? '').slice(6);
    if (q.includes('issue(number:')) return JSON.stringify({ data: { repository: { issue: { id: 'I_940', number: 940, title: 'One Journal', state: 'OPEN', body, projectItems: { nodes: [] }, subIssues: { nodes: [] } } } } });
    if (args[0] === 'issue' && args[1] === 'view') return issueSaid(body, { number: 940, title: 'One Journal' });
    if (args[0] === 'issue' && args[1] === 'edit') return log.push(['edit', input]), '';
    const board = boardAnswer(q);
    if (board != null) return board;
    throw new Error(`unexpected gh ${args.join(' ').slice(0, 100)}`);
  };
  const moved = setState(940, 'running', { gh, write });
  assert.equal(log.length, 1, 'the line moved');
  const answer = await moved.journal;
  assert.deepEqual(answer, { ok: true, written: { trains: 1 } });
  assert.deepEqual(urls.map((u) => u.replace(/^.*\/datasets\/[^/]+/, '')), ['/tables/trains', '/tables/trains/insertAll'], 'the table\'s schema, read for rt_version (#1749), then the row');
  assertNoReadBack(quality('journal.mjs'));
  assert.doesNotMatch(quality('record.mjs'), /\bquery\b/);
  assert.doesNotMatch(read(`${systemPrefix()}train/signal.mjs`), /import \{[^}]*\bquery\b[^}]*\} from '\.\.\/quality\/journal\.mjs'/);
});

test('the no-read-back guard: every reader planted in appendRows fails it, and so does a missing marker', () => {
  const seam = quality('journal.mjs');
  assertNoReadBack(seam);
  for (const reader of ['query', 'dryRun', 'adapterQuery', 'adapterDryRun', 'sqliteQuery', 'sqliteDryRun']) {
    const planted = seam.replace(/(export async function appendRows\([^\n]*\n)/, `$1  ${reader}('SELECT 1', { token });\n`);
    assert.notEqual(planted, seam);
    assert.throws(() => assertNoReadBack(planted), assert.AssertionError, reader);
  }
  assert.throws(() => assertNoReadBack(seam.replace(APPEND_ROWS, 'export async function writeRows(')), /no `export async function appendRows\(` in the seam/);
  assert.throws(() => assertNoReadBack(seam.slice(0, seam.indexOf('export function query('))), /no top-level export after/);
});

test('setState writes a trains row on every move, and a failed write is only a warning', async () => {
  let body = ['**Kind:** cart', '**Short name:** One Journal', '**Version:** 0.5.18.', '**State:** running', '', '## Goal'].join('\n');
  const gh = (args, input) => {
    const q = (args.find((a) => a.startsWith('query=')) ?? '').slice(6);
    if (q.includes('issue(number:')) return JSON.stringify({ data: { repository: { issue: { id: 'I_940', number: 940, title: 'x', state: 'OPEN', body, projectItems: { nodes: [] }, subIssues: { nodes: [] } } } } });
    if (args[0] === 'issue' && args[1] === 'view') return issueSaid(body, { number: 940, title: 'x' });
    if (args[0] === 'issue' && args[1] === 'edit') return (body = input), '';
    const board = boardAnswer(q);
    if (board != null) return board;
    throw new Error(`unexpected gh ${args.join(' ')}`);
  };
  const rows = [];
  const write = async (tables) => (rows.push(...tables.trains), { ok: true, written: { trains: 1 } });
  await setState(940, 'arrived', { gh, write }).journal;
  assert.deepEqual([rows[0].state, rows[0].from_state, rows[0].forced, rows[0].kind, rows[0].short_name, rows[0].version, rows[0].source], ['arrived', 'running', false, 'cart', 'One Journal', '0.5.18', 'signal']);
  const again = setState(940, 'arrived', { gh, write });
  assert.equal(again.line, false);
  await again.journal;
  assert.equal(rows[1].event_id, rows[0].event_id);
  await setState(940, 'ready', { gh, write, force: true }).journal;
  assert.deepEqual([rows[2].state, rows[2].forced, rows[2].from_state], ['ready', true, 'arrived']);
  assert.match(rows[2].event_id, /^940:state:ready:forced:/);
  await setState(940, 'running', { gh, write, force: true }).journal;
  assert.equal(rows[3].forced, false);
  await setState(940, 'running', { gh, write, force: true }).journal;
  assert.deepEqual([rows[4].state, rows[4].forced], ['running', true]);
  await setState(940, 'running', { gh, write }).journal;
  assert.equal(rows[5].forced, false);
  const onBoard = (args, input) => {
    const q = (args.find((a) => a.startsWith('query=')) ?? '').slice(6);
    if (q.includes('issue(number:')) return JSON.stringify({ data: { repository: { issue: { number: 940, title: 'x', state: 'OPEN', body, projectItems: { nodes: [{ id: 'item-940', project: { number: 2 }, fieldValues: { nodes: [] } }] }, subIssues: { nodes: [] } } } } });
    if (args[0] === 'issue' && args[1] === 'view') return issueSaid(body, { number: 940, title: 'x' });
    if (args[0] === 'issue' && args[1] === 'edit') return (body = input), '';
    throw new Error('GraphQL is rate-limited');
  };
  const before = rows.length;
  const thrown = (() => {
    try {
      setState(940, 'arrived', { gh: onBoard, write });
    } catch (error) {
      return error;
    }
    return null;
  })();
  assert.match(thrown?.message ?? '', /rate-limited/);
  await thrown.journal;
  assert.equal(rows.length, before + 1, 'the moved line has its row though the board failed');
  const warned = [];
  const failed = await journalState(940, 'arrived', { state: 'running' }, { write: () => { throw new Error('BigQuery is down'); }, warn: (l) => warned.push(l) });
  assert.equal(failed.ok, false);
  assert.match(warned[0], /#940 -> arrived not written \(BigQuery is down\); the State line stands/);
  const rejected = await journalState(940, 'arrived', { state: 'running' }, { write: async () => Promise.reject(new Error('503')), warn: (l) => warned.push(l) });
  assert.equal(rejected.ok, false);
  let resolved = false;
  await runSignal({ tickImpl: () => ({ warnings: [], unposted: [], journal: new Promise((ok) => setTimeout(() => ok((resolved = true)), 5)) }) });
  assert.equal(resolved, true);
  assert.equal(STATES, TRAIN_STATES);
});

test('the furthest state reached: an out-of-order write moves nothing back', () => {
  const rows = TRAIN_STATE_CASE.rows;
  assert.deepEqual(trainState(rows, 9701), { state: 'arrived', state_at: '2026-10-15T20:00:00.000Z', forced_at: null });
  assert.deepEqual(trainState(rows, 9702), { state: 'draft', state_at: '2026-10-14T09:00:00.000Z', forced_at: '2026-10-14T09:00:00.000Z' });
  assert.deepEqual(trainState(rows, 9703), { state: 'running', state_at: '2026-10-14T12:00:00.000Z', forced_at: '2026-10-13T12:00:00.000Z' });
  assert.equal(trainState(rows, 9704), null);
  assert.equal(trainState(rows, 1), null);
  // BigQuery's REST rows are strings: a forced 'true' is forced.
  assert.equal(trainState([{ train_issue: '5', state: 'arrived', recorded_at: AT }, { train_issue: '5', state: 'ready', forced: 'true', recorded_at: '2026-10-16T00:00:00Z' }], 5).state, 'ready');
  const want = trainStatesWant();
  assert.deepEqual(want.map((r) => [r.train_issue, r.state, r.short_name]), [[9701, 'arrived', 'Fixture One, renamed'], [9702, 'draft', null], [9703, 'running', null], [9704, null, null]]);
  const latest = quality('views/trains_latest.sql');
  const sql = trainStatesSql(latest);
  assert.ok(!sql.includes('{{project}}.{{dataset}}'), 'the fixture reads no production table');
  assert.equal((sql.match(/STRUCT\(/g) ?? []).length, rows.length);
  assert.match(latest, new RegExp(TRAIN_STATES.map((s, i) => `WHEN '${s}' THEN ${i}`).join(' ')));
});

test('v_trains: the recorded row first, derived otherwise, a whole-train review counted once', () => {
  const view = quality('views/v_trains.sql');
  const sql = trainsSql(view, TRAINS_RECORDED_CASE, { latestView: quality('views/trains_latest.sql'), columns: TRAIN_RECORDED_COLUMNS });
  assert.ok(!sql.includes('{{project}}.{{dataset}}'), 'the fixture reads no production view');
  assert.deepEqual(
    trainsRecordedWant().map((t) => [t.train_issue, t.state, t.state_from, t.version, t.review_cost_usd, t.review_cost_unknown, t.to_pay_usd]),
    [
      [9001, 'arrived', 'recorded', '0.5.9', 0.5, 1, 0.5],
      [9002, 'arrived', 'derived', '0.1.303', null, 1, 0],
      [9003, 'running', 'derived', null, null, null, null],
    ],
  );
  const live = trainsUnchangedSql(view);
  assert.match(live, /SELECT \* FROM `\{\{project\}\}\.\{\{dataset\}\}\.trains_latest` WHERE FALSE/);
  assert.match(live, /EXCEPT DISTINCT/);
  assert.match(view, /WHERE \(pr IS NULL OR source = 'codex-release'\) AND train_issue IS NOT NULL/);
  assert.match(VIEWS.join(' '), /\btrains_latest train_events_latest manual_steps_latest\b[\s\S]*\bv_trains\b/);
});

test('a review of the whole train with no PR: one review, no car, its cost once', () => {
  const facts = quality('views/review_runs_facts.sql');
  for (const on of ['r.pr IS NOT DISTINCT FROM f.pr', 'me.pr IS NOT DISTINCT FROM p.pr', 'other.pr IS NOT DISTINCT FROM p.pr', 's.pr IS NOT DISTINCT FROM k.pr', 'n.pr IS NOT DISTINCT FROM r.pr', 'j.pr IS NOT DISTINCT FROM r.pr']) assert.ok(facts.includes(on), on);
  const sql = { review_runs_facts: facts, v_reviewer_stats: quality('views/v_reviewer_stats.sql') };
  const q = reviewersSql(sql, 'v_reviewer_stats', undefined, ['series', 'reviews', 'cars']);
  assert.ok(!q.includes('{{project}}.{{dataset}}'));
  assert.match(q, /CAST\(NULL AS INT64\) AS `pr`, 'w1' AS `head`/);
  assert.deepEqual(WHOLE_TRAIN_WANT.map((r) => r[2]), [0, 0]);
  const costs = costsSql(quality('views/v_costs.sql'));
  assert.ok(!/`\{\{project\}\}[^`]*`/.test(costs), 'no production table is read, the billing export included');
  assert.deepEqual(COSTS_CASE.want.map((r) => r[3]), [0.7, 1, 0.3, 0.4, 0.9]);
  assert.match(quality('views/v_costs.sql'), /WHERE c\.pr IS NOT NULL OR \(r\.pr IS NULL AND r\.train_issue IS NOT NULL\)/);
});

test('a train-level review with no PR is recorded against its train', () => {
  const results = [
    { pr: 501, merge: 'a'.repeat(40), title: 'car', gate: 'PASS', kept: [{ severity: 'P2', title: 'x', where: 'a.mjs:1' }], dropped: [], stray: [], readable: 2, changedRead: 2, seconds: 60, costUsd: 0.2 },
    { pr: null, whole: true, head: 'b'.repeat(40), title: 'the whole train', gate: 'PASS', kept: [{ severity: 'P1', title: 'y', where: 'b.mjs:9' }], dropped: [], stray: [], readable: 9, changedRead: 7, seconds: 300, costUsd: 0.5 },
    { pr: null, head: 'c'.repeat(40), title: 'lost its PR', gate: 'PASS', kept: [{ severity: 'P1', title: 'z', where: 'c.mjs:1' }], dropped: [], stray: [] },
  ];
  const run = trainRun({ reviewer: 'deepseek_agentic', results, runAt: AT, source: 'deepseek-train' });
  assert.deepEqual(run.prs.map((p) => p.pr), [null, 501]);
  const { review_runs, findings } = trainRows({ train: 940, runs: [run] }, { recordedAt: AT });
  assert.deepEqual(review_runs.map((r) => [r.pr, r.train_issue, r.round, r.kept, r.cost_usd]), [[null, 940, null, 1, '0.500'], [501, 940, null, 1, '0.200']]);
  assert.deepEqual(findings.map((f) => [f.pr, f.finding_id, f.train_issue]), [[null, 'A1', 940], [501, 'A2', 940]]);
  assert.equal(runStats(run, null).kept, 1, 'the whole brief alone');
  assert.equal(runStats(run, 501).kept, 1);
  assert.equal(runStats(run).kept, 2, 'the whole run');
  for (const name of ['review_runs', 'findings']) {
    const cols = schema(name);
    assert.equal(cols.find((c) => c.name === 'pr').mode, 'NULLABLE', `${name}.pr is relaxed (one-way, #940's decision 2)`);
    assert.equal(cols.find((c) => c.name === 'train_issue').mode, 'NULLABLE');
  }
});

test('the train journal tables: partitioned on recorded_at, clustered, keyed', () => {
  const setup = quality('setup.sh');
  assert.match(setup, /^table trains recorded_at train_issue,state "/m);
  assert.match(setup, /^table train_events recorded_at train_issue,stage "/m);
  assert.match(setup, /^table manual_steps recorded_at train_issue,status "/m);
  const required = { trains: ['event_id', 'train_issue', 'recorded_at', 'source'], train_events: ['event_id', 'train_issue', 'ts', 'recorded_at', 'source', 'stage'], manual_steps: ['event_id', 'step_id', 'train_issue', 'recorded_at', 'source', 'status'] };
  for (const [name, keys] of Object.entries(required)) {
    const cols = schema(name);
    assert.deepEqual(cols.filter((c) => c.mode === 'REQUIRED').map((c) => c.name), keys, name);
    for (const c of cols) assert.ok(c.description?.length > 10, `${name}.${c.name} is described`);
    assert.match(quality(`views/${name}_latest.sql`), new RegExp(`CREATE OR REPLACE VIEW \`\\{\\{project\\}\\}\\.\\{\\{dataset\\}\\}\\.${name}_latest\``));
  }
  for (const file of [`${systemPrefix()}quality/journal.mjs`, `${systemPrefix()}quality/journal-check.mjs`]) assert.match(read(file).split('\n').slice(0, 2).join('\n'), /^(#!.*\n)?\/\/ @ts-check$/m, file);
});

test('journal-check: one !! per gap, never a verdict', async () => {
  const merged = [
    { number: 1047, headRefName: 'feat/944-runtime-config', title: 'a' },
    { number: 1050, headRefName: 'feat/945-train-journal', title: 'b' },
    { number: 1051, headRefName: 'train/0.5.18', title: 'release' },
    { number: 1052, headRefName: 'fix/999-other', title: 'c' },
  ];
  assert.deepEqual(carPrs([944, 945], merged), [{ car: 944, pr: 1047 }, { car: 945, pr: 1050 }]);
  assert.deepEqual(prGaps(940, [{ car: 944, pr: 1047 }, { car: 945, pr: 1050 }], [{ pr: '1047', cars: '1', merged: '1', reviews: '2', tests: '3' }, { pr: '1050', cars: '1', merged: '0', reviews: '0', tests: '1' }]), [
    "!!    #940 PR #1050 (car #945): no `merged` event (car_events), no review of the car's own (review_runs with a round)",
  ]);
  assert.match(prRowsSql([1047, 1050]).bigquery, /UNNEST\(\[1047, 1050\]\)/);
  const since = '2026-10-16T00:00:00Z';
  assert.equal(stateGap(702, { line: 'arrived', recorded: null, since, lastCar: '2026-10-14T00:00:00Z' }), null);
  assert.equal(stateGap(702, { line: 'arrived', recorded: null, since: null, lastCar: '2026-10-20T00:00:00Z' }), null);
  assert.match(stateGap(970, { line: 'running', recorded: null, since, lastCar: '2026-10-17T00:00:00Z' }), /#970: its State line says running, and the journal has no row/);
  assert.match(stateGap(940, { line: 'arrived', recorded: { state: 'running' }, since, lastCar: null }), /the move to arrived has no row/);
  assert.match(stateGap(940, { line: 'ready', recorded: { state: 'running' }, since, lastCar: null }), /moved back with no forced row/);
  assert.equal(stateGap(940, { line: 'arrived', recorded: { state: 'arrived' }, since, lastCar: null }), null);
  assert.deepEqual(gateGaps([
    { train_issue: '940', car_issue: '945', go_at: 'x', released_at: null, merged: 'true' },
    { train_issue: '940', car_issue: '946', go_at: 'y', released_at: null, merged: 'false' },
    { train_issue: '940', car_issue: '944', go_at: 'z', released_at: 'w', merged: true },
  ]), ['!!    #940 car #945: a gate GO at x and no lease released after it, though the car has merged']);

  const gh = (args) => {
    if (args[0] === 'pr') return merged;
    const repository = { nameWithOwner: 'example-owner/example-repo' };
    if (args.at(-1).includes('issue(number: 940)')) return { data: { repository: { issue: { repository, subIssues: { nodes: [944, 945].map((number) => ({ number, repository })) } } } } };
    if (args[0] === 'issue' && args[2] === '940') return { body: '**State:** running\n', url: 'https://github.com/example-owner/example-repo/issues/940' };
    throw new Error(`unexpected gh ${args.join(' ')}`);
  };
  const queryImpl = async (q) => {
    const sql = q.bigquery ?? q;
    if (sql.includes('trains_latest')) return [{ train_issue: '940', state: 'running', first_recorded_at: '2026-10-15T00:00:00Z' }];
    if (sql.includes('MAX(opened_at)')) return [{ train_issue: '940', last_car: '2026-10-15T12:00:00Z' }];
    if (sql.includes('gate_runs_latest')) throw new Error('query: 404 Not found: Table example-project:example_dataset.gate_runs_latest');
    if (sql.includes('INFORMATION_SCHEMA')) return [];
    if (sql.includes('inbox_ledger')) return [];
    return [{ pr: '1047', cars: '1', merged: '1', reviews: '1', tests: '1' }, { pr: '1050', cars: '1', merged: '1', reviews: '1', tests: '1' }];
  };
  const box = { where: 'stand-in', moves: true, list: async () => [] };
  const { lines, gaps } = await checkJournal({ token: 't', queryImpl, gh, deployment: null, box });
  assert.equal(gaps, 0, lines.join('\n'));
  assert.deepEqual(lines, [
    'OK    #940: 2 merged car PRs, each with its car, merge, review and test rows',
    'OK    #940: state running, as its State line says',
    'WAIT  gate GOs: gate_runs is not there yet (car #946 creates it): not checked',
    "OK    inbox_ledger: over the last 14 days no file rejected, and every appended file's rows in the journal",
    'OK    inbox stand-in: 0 files, each with its row in inbox_ledger',
    'WAIT  parity test-run: no shadowed file in the ledger over the last 14 days: nothing to compare',
    'WAIT  parity car-review: no shadowed file in the ledger over the last 14 days: nothing to compare',
    "WAIT  repo column: not yet on any journal table (bash rational-trains/quality/setup.sh --tables adds it, and changes no row): the first deployment's writes do not need it, a second deployment's are refused until then",
  ]);
  const down = await checkJournal({ trains: [940], token: 't', queryImpl: async () => { throw new Error('503 backend'); }, gh, box });
  assert.ok(down.lines.some((l) => /^!! {4}trains_latest could not be read \(503 backend\)/.test(l)), down.lines.join('\n'));
  const blind = await checkJournal({ token: 't', queryImpl: async () => { throw new Error('403 Access Denied'); }, gh, box });
  assert.ok(blind.gaps >= 1, blind.lines.join('\n'));
  assert.ok(!blind.lines.some((l) => /holds no train/.test(l)), blind.lines.join('\n'));
  const empty = await checkJournal({ token: 't', queryImpl: async () => [], gh, box });
  assert.deepEqual([empty.gaps, empty.lines.length, /holds no train yet/.test(empty.lines[0])], [0, 6, true], 'an empty journal read surely is still OK');
  const full = Array.from({ length: MERGED_LIMIT }, (_, k) => ({ number: k + 1, headRefName: `feat/${k + 1}-x`, title: 'x' }));
  const capped = await checkJournal({ token: 't', queryImpl, gh: (args) => (args[0] === 'pr' ? (assert.ok(args.includes(String(MERGED_LIMIT))), full) : gh(args)), box });
  assert.ok(capped.gaps >= 1, capped.lines.join('\n'));
  assert.ok(capped.lines.some((l) => l.startsWith('!!') && l.includes(`limit of ${MERGED_LIMIT}`)), capped.lines.join('\n'));
  assert.ok(MERGED_LIMIT > 406, 'above the 406 merged PRs of 2026-10-15');
  const report = renderTrainReport([], null, { journal: { lines: ['!!    #940 PR #1050 (car #945): no car row (cars)'], gaps: 1 } });
  assert.match(report, /### The journal \(#945\)[\s\S]*\*\*1 gap\*\*[\s\S]*!! {4}#940 PR #1050/);
  assert.match(journalSection(new Error('no gcloud')), /\*\*Not checked:\*\* no gcloud\./);
  const src = quality('journal-check.mjs');
  assert.doesNotMatch(src, /\b(append|record)\(/);
  assert.doesNotMatch(src, /process\.exit(Code)?\s*=?\s*\(?1/);
});

const SOURCE = 'example-project.example_dataset example-owner/example-repo';

/** @param {string} file @param {(tbl: string) => [string, string | null, string | null] | null} rowOf source, bootstrapped_at, watermark */
function mirror(file, rowOf) {
  const db = openDatabase(file);
  ensureTables(db);
  const put = db.prepare('INSERT INTO _synced (tbl, source, bootstrapped_at, watermark, rows) VALUES (?, ?, ?, ?, 0)');
  for (const tbl of pulledTables()) {
    const row = rowOf(tbl);
    if (row) put.run(tbl, ...row);
  }
}

// protects: a local copy read while one table is half-pulled, empty-and-unmarked, or another project's
test('pullReady: every pulled table bootstrapped from this source, old or empty; an interrupted one, another source or no file is not', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1334-'));
  try {
    const at = (name) => path.join(dir, `${name}.db`);
    const ready = (name) => pullReady({ file: at(name), source: () => SOURCE });
    assert.deepEqual(NOT_PULLED.filter((t) => pulledTables().includes(t)), []);
    assert.ok(pulledTables().includes('trains') && pulledTables().includes('notifications'));
    assert.equal(ready('none'), false);
    assert.equal(fs.existsSync(at('none')), false, 'a check makes no file');
    const old = openDatabase(at('old'));
    old.exec('CREATE TABLE trains (event_id TEXT)');
    assert.equal(ready('old'), false, 'a journal from before _synced');
    mirror(at('whole'), () => [SOURCE, '2026-11-20T00:00:00Z', '2019-01-01T00:00:00Z']);
    assert.equal(ready('whole'), true, 'old history and empty tables, each bootstrapped');
    mirror(at('cut'), (t) => [SOURCE, t === 'cars' ? null : '2026-11-20T00:00:00Z', '2026-11-20T00:00:00Z']);
    assert.equal(ready('cut'), false, 'an interrupted bootstrap: a watermark is not completion');
    mirror(at('gap'), (t) => (t === 'notifications' ? null : [SOURCE, '2026-11-20T00:00:00Z', null]));
    assert.equal(ready('gap'), false, 'a table never pulled');
    mirror(at('moved'), () => ['other-project.example_dataset example-owner/example-repo', '2026-11-20T00:00:00Z', null]);
    assert.equal(ready('moved'), false, 'another project');
    assert.equal(pullReady({ file: at('whole'), source: () => `${SOURCE}@1a2b3c4d` }), false, 'another install of the same repository');
    assert.equal(pullReady({ file: at('whole'), source: () => { throw new Error('not configured'); } }), false);
    fs.writeFileSync(at('torn'), 'not a database, a file cut short');
    fs.writeFileSync(`${at('torn')}-wal`, '');
    assert.equal(ready('torn'), false, 'an unreadable file reads the write store, never throws');
    assert.equal(pullSource(), `example-project.example_dataset ${repoStamp() ?? ''}`, 'the project, the dataset and the repository with its install');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const SPLIT = `
import fs from 'node:fs';
import path from 'node:path';
import { openDatabase } from './lib/sqlite.mjs';
import * as journal from './quality/journal.mjs';
import { run as probe } from './quality/probe.mjs';
import { ensureTables, journalFile, pulledTables } from './quality/sqlite-schema.mjs';
const T = '\`{{project}}.{{dataset}}.trains\`';
if (process.env.MIRROR !== 'none') {
  fs.mkdirSync(path.dirname(journalFile()), { recursive: true });
  const db = openDatabase(journalFile());
  ensureTables(db);
  db.exec("INSERT INTO trains (event_id, train_issue, recorded_at, source, state) VALUES ('pulled', 9334, 0, 'pull', 'running')");
  const source = process.env.MIRROR === 'other' ? 'other-project.other_dataset x' : journal.pullSource();
  const synced = process.env.MIRROR === 'unsynced' ? null : new Date().toISOString();
  for (const t of pulledTables()) db.prepare('INSERT INTO _synced (tbl, source, bootstrapped_at, synced_at, rows) VALUES (?, ?, ?, ?, 0)').run(t, source, '2026-11-20T00:00:00Z', synced);
}
const sent = [];
const answer = (url, body) => (!body ? { schema: { fields: [{ name: 'repo' }, { name: 'rt_version' }] } } : url.endsWith('/queries') ? { jobComplete: true, schema: { fields: [{ name: 'n' }] }, rows: [{ f: [{ v: '7' }] }] } : {});
const fetchImpl = async (url, init = {}) => (sent.push([String(url).replace(/^.*\\/projects\\/[^/]+/, ''), init.headers?.Authorization ?? null]), new Response(JSON.stringify(answer(String(url), init.body))));
const count = async () => (await journal.query('SELECT COUNT(*) AS n FROM ' + T + ' WHERE train_issue = 9334', { token: journal.readToken(), fetchImpl }))[0].n;
const out = { write: journal.writeStore(), read: journal.readStore(), readToken: journal.readToken(), names: [journal.journalName('trains'), journal.journalName('trains', { from: 'write' })] };
out.local = await count();
out.cloud = (await journal.query('SELECT 7 AS n', { token: journal.gcloudToken(), fetchImpl, from: 'write' }))[0].n;
await journal.append('trains', [journal.trainStateRow({ train: 9334, state: 'ready', source: 'signal', recordedAt: '2026-11-20T00:00:00Z' })], { token: journal.gcloudToken(), fetchImpl });
out.after = await count();
out.refused = await journal.query('SELECT 1', { token: 'sqlite', fetchImpl, from: 'write' }).then(() => null, (e) => e.message);
fs.writeFileSync(path.join(process.env.HOME, 'targets.json'), JSON.stringify([{ name: 'app', url: 'https://example.test/' }]));
await probe({ settings: { get: (k) => (k === 'probeTargets' ? 'targets.json' : null) }, root: process.env.HOME, fetchImpl: async () => new Response('ok'), journalFetch: fetchImpl, token: () => journal.gcloudToken(), notify: () => true, log: () => {}, warn: () => {} });
out.sent = sent.filter(([url]) => !url.endsWith('/tables/trains') && !url.endsWith('/tables/probe_runs'));
console.log(JSON.stringify(out));
`;

/** @param {string} mirrorMode */
function split(mirrorMode) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1334-home-'));
  const answers = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1334-stub-'));
  fs.writeFileSync(path.join(answers, 'gcloud.out'), 'ya29.cloud\n');
  try {
    const env = { ...process.env, HOME: home, [TEST_REAL_HOME]: home, RT_GCP_PROJECT: 'example-project', RT_STUB_ANSWERS: answers, RT_QUALITY_OFF: '1', MIRROR: mirrorMode };
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', SPLIT], { cwd: systemRoot(), encoding: 'utf8', env });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout.trim().split('\n').at(-1));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(answers, { recursive: true, force: true });
  }
}

const QUERY = ['/queries', 'Bearer ya29.cloud'];
const INSERT = ['/datasets/example_dataset/tables/trains/insertAll', 'Bearer ya29.cloud'];
const PROBE = [QUERY, ['/datasets/example_dataset/tables/probe_runs/insertAll', 'Bearer ya29.cloud']];

// protects: a cloud write that lands locally, or loses its token, once reads turn local; a write-store reader read from the copy
test('a bootstrapped copy: ordinary reads local with no gcloud, { from: "write" } reads, appends and the probe still BigQuery with its token', () => {
  const local = split('ready');
  assert.deepEqual([local.write, local.read, local.readToken], ['bigquery', 'sqlite', 'sqlite']);
  assert.deepEqual(local.names, ['`trains` in the SQLite journal', '`example_dataset.trains`']);
  assert.deepEqual([local.local, local.cloud, local.after], ['1', '7', '1'], 'the append went to BigQuery, not into the copy');
  assert.match(local.refused, /a `\{ from: 'write' \}` read takes gcloudToken\(\)/);
  assert.deepEqual(local.sent, [QUERY, INSERT, ...PROBE]);
  for (const mode of ['none', 'other', 'unsynced']) {
    const cloud = split(mode);
    assert.deepEqual([cloud.write, cloud.read, cloud.readToken, cloud.names[0]], ['bigquery', 'bigquery', 'ya29.cloud', '`example_dataset.trains`'], mode);
    assert.deepEqual(cloud.sent, [QUERY, QUERY, INSERT, QUERY, ...PROBE], `${mode}: every read BigQuery's, as before`);
  }
});

const WRITE_READERS = ['quality/ingest-inbox.mjs', 'train/gate-row.mjs', 'train/ingest.mjs', 'quality/probe.mjs', 'quality/history.mjs', 'quality/coupling.mjs', 'train/deployment.mjs', 'quality/journal-install.mjs', 'quality/check-views.mjs', 'quality/telemetry/receiver.mjs', 'quality/replay-selection.mjs', 'quality/journal-check.mjs', 'train/queue-skip.mjs',
  'train/manual-step.mjs', 'train/close-out-close.mjs', 'quality/train-marks.mjs', 'quality/prod-verify.mjs', 'quality/statuses.mjs', 'quality/project-fields.mjs', 'quality/backfill-statuses.mjs', 'quality/backfill-human.mjs', 'quality/backfill-test-runs.mjs', 'quality/backfill/methodology-version.mjs', 'quality/railgun.mjs', 'quality/reliability.mjs', 'quality/bench/report.mjs'];

// protects: a reader of its own write or of BigQuery itself moved onto the copy by the switch
test('the write-store readers name { from: "write" }, and no tool reads the old one-store switch', () => {
  for (const file of WRITE_READERS) assert.match(read(`${systemPrefix()}${file}`), /from: 'write'/, file);
  assert.doesNotMatch(read(`${systemPrefix()}quality/check-views.mjs`), /\bquery, token\b/, "check-views hands its helpers the write store's query");
  assert.deepEqual(sources([systemPrefix(), 'tools']).filter((f) => /\bjournalStore\(/.test(read(f))), []);
});
