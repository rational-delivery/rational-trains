// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { billedCost, buildTimes } from '../build-times.mjs';
import { buildCost, writeBackfillRun } from '../../quality/backfill-test-runs.mjs';
import { e2eRunRow } from '../../quality/write-e2e-run.mjs';
import { recordRun, sweepRunRow } from '../../quality/write-sweep-run.mjs';
import { LATE_COLUMNS, lateColumnsNamed, writeTestRun } from '../../quality/write-test-run.mjs';
import { runRow, wrapperRow } from '../../quality/testRuns.mjs';

// Cloud Build bills from createTime, not startTime: the machine's provisioning is on the bill.

const here = path.dirname(fileURLToPath(import.meta.url));
const DESCRIBE = '2026-10-15T10:00:00.123Z 2026-10-15T10:00:50.623Z 2026-10-15T10:03:20.623Z';

test('a describe line gives the run time and the provisioning apart', () => {
  assert.deepEqual(buildTimes(DESCRIBE), { buildSeconds: 150, provisionSeconds: 51 });
  assert.deepEqual(buildTimes(`${DESCRIBE}\n`), { buildSeconds: 150, provisionSeconds: 51 });
  assert.deepEqual(buildTimes(''), { buildSeconds: null, provisionSeconds: null });
  assert.deepEqual(buildTimes('2026-10-15T10:00:00Z 2026-10-15T10:00:50Z'), { buildSeconds: null, provisionSeconds: null });
  assert.deepEqual(buildTimes('2026-10-15T10:01:00Z 2026-10-15T10:00:50Z 2026-10-15T10:03:20Z'), { buildSeconds: 150, provisionSeconds: null });
  assert.deepEqual(buildTimes('2026-10-15T10:00:50Z 2026-10-15T10:00:50Z 2026-10-15T10:03:20Z'), { buildSeconds: 150, provisionSeconds: 0 });
});

test('the billed cost is run time plus provisioning, or nothing', () => {
  const E2_32 = 32 * 0.002064 + 32 * 0.0004515;
  // 150 s run + 50 s wait = 200 s at $0.0805 a minute.
  assert.equal(billedCost(150, 50, E2_32), 0.268);
  assert.equal(billedCost('150', '50', E2_32), 0.268);
  assert.equal(billedCost(150, 0, E2_32), 0.201);
  assert.equal(billedCost(150, null, E2_32), null);
  assert.equal(billedCost(150, '', E2_32), null);
  assert.equal(billedCost(null, 50, E2_32), null);
  assert.equal(billedCost(0, 50, E2_32), null);
});

test('the command prints "<build> <provision>" for the wrappers to read', () => {
  const run = (input) => execFileSync(process.execPath, [path.join(here, '../build-times.mjs')], { input, encoding: 'utf8' });
  assert.equal(run(DESCRIBE), '150 51');
  assert.equal(run('2026-10-15T10:01:00Z 2026-10-15T10:00:50Z 2026-10-15T10:03:20Z'), '150');
  assert.equal(run(''), '');
});

test('the three wrappers read createTime and hand the wait to the journal, cloud-test.sh through its adapter', () => {
  for (const name of ['cloud-e2e.sh', 'cloud-sweep.sh']) {
    const text = fs.readFileSync(path.join(here, '..', name), 'utf8');
    assert.ok(!text.includes('value(startTime,finishTime)'), `${name} still prices from startTime`);
    assert.match(text, /--format='value\(createTime,startTime,finishTime\)' 2>\/dev\/null \|\| true\) \| node (?:rational-trains|\$rt)\/ci\/build-times\.mjs/, name);
    assert.match(text, /read -r build_seconds provision_seconds <<<"\$times" \|\| true/, name);
  }
  const adapter = fs.readFileSync(path.join(here, '../../lib/test-executor/cloud-build.mjs'), 'utf8');
  assert.match(adapter, /buildTimes\(read\(gcloud, \['builds', 'describe', id, \.\.\.where, '--format=value\(createTime,startTime,finishTime\)'\]\)\)/, '#2222: cloud-test.sh prices through the Cloud Build adapter');
  assert.match(adapter, /seconds: \{ run: times\.buildSeconds, provision: times\.provisionSeconds \}/);
  const test = fs.readFileSync(path.join(here, '../cloud-test.sh'), 'utf8');
  assert.match(test, /IFS='\|' read -r reports_at build_seconds provision_seconds <<< "\$outcome"/);
  assert.match(test, /"\$coverage" "\$BUCKET" "\$provision_seconds" "\$tmp\/local-static\.json" "\$tmp\/outcome\.json"\n/);
  assert.match(test, /costUsd: ran && PER_MINUTE != null && provision != null && provision >= 0 \? Math\.round\(\(\(ran \+ provision\) \/ 60\) \* PER_MINUTE \* 1000\) \/ 1000 : null/);
  for (const name of ['cloud-e2e.sh', 'cloud-sweep.sh']) {
    assert.match(fs.readFileSync(path.join(here, '..', name), 'utf8'), /--build-seconds "\$\{build_seconds:-\}" --provision-seconds "\$\{provision_seconds:-\}"/, name);
  }
});

test('e2e and sweep rows carry provision_seconds and a price that includes it', () => {
  const sweep = sweepRunRow({ run: 'x', buildSeconds: '300', provisionSeconds: '50' });
  assert.deepEqual([sweep.build_seconds, sweep.provision_seconds, sweep.cost_usd], [300, 50, '0.117']);
  const e2e = e2eRunRow({ run: 'x', buildSeconds: '300', provisionSeconds: '50' });
  assert.deepEqual([e2e.build_seconds, e2e.provision_seconds, e2e.cost_usd], [300, 50, '0.117']);
  const unknown = sweepRunRow({ run: 'x', buildSeconds: '300', provisionSeconds: '' });
  assert.deepEqual([unknown.build_seconds, unknown.provision_seconds, unknown.cost_usd], [300, null, null]);
});

test('a sweep or e2e table without provision_seconds still gets the run', async () => {
  const calls = [];
  const behind = async (tables) => {
    calls.push(tables);
    const [[, [row]]] = Object.entries(tables);
    return 'provision_seconds' in row ? { ok: false, error: 'sweep_runs: row 0 refused: [{"message":"no such field: provision_seconds."}]', written: {} } : { ok: true, written: { sweep_runs: 1 } };
  };
  const row = sweepRunRow({ run: 'x', buildSeconds: '300', provisionSeconds: '50' });
  const r = await recordRun('sweep_runs', row, { recordImpl: behind });
  assert.equal(r.ok, true);
  assert.match(r.schemaBehind, /sweep_runs has no provision_seconds yet \(bash rational-trains\/quality\/setup\.sh --tables adds it\)/);
  assert.equal(calls.length, 2);
  assert.equal('provision_seconds' in calls[1].sweep_runs[0], false);
  assert.equal(calls[1].sweep_runs[0].cost_usd, '0.117');
  const fine = await recordRun('e2e_runs', row, { recordImpl: async () => ({ ok: true, written: { e2e_runs: 1 } }) });
  assert.equal(fine.schemaBehind, undefined);
  const warned = [];
  let n = 0;
  const bad = await recordRun('sweep_runs', row, { recordImpl: async () => ((n += 1), { ok: false, error: 'Cannot convert value', written: {} }), warn: (line) => warned.push(line) });
  assert.equal(bad.ok, false);
  assert.equal(n, 1);
  assert.deepEqual(warned, ['not written (Cannot convert value); nothing else is affected']);
});

test('test_runs without provision_seconds keeps the typed share, and the run', async () => {
  assert.deepEqual(lateColumnsNamed('no such field: provision_seconds.'), ['provision_seconds']);
  assert.deepEqual(lateColumnsNamed('no such field: type_checked_pct.'), ['type_checked_pct', 'type_checked_files', 'type_checked_total']);
  assert.deepEqual(lateColumnsNamed('no such field.'), [...LATE_COLUMNS]);
  const cache = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'w1029-')), 'c.json');
  fs.writeFileSync(cache, JSON.stringify({ commit: 'a95f3d39', branch: 'fix/1029-x', run: '2026-10-22T02-48-09Z_fix-1029-x_a95f3d39_496eaa', exit: 0, wallSeconds: 300, buildSeconds: 150, provisionSeconds: 51, costUsd: 0.27, typeChecked: { checked: 1, total: 2, pct: 50 }, verdict: 'PASSED' }));
  const sent = [];
  const ok = (body = {}) => ({ ok: true, status: 200, text: async () => JSON.stringify(body), json: async () => body });
  const fetchImpl = async (url, init) => {
    const rows = JSON.parse(init.body).rows.map((r) => r.json);
    const table = url.split('/tables/')[1].split('/')[0];
    if (table === 'test_runs' && rows.some((r) => 'provision_seconds' in r)) {
      return ok({ insertErrors: [{ index: 0, errors: [{ reason: 'invalid', location: 'provision_seconds', message: 'no such field: provision_seconds.' }] }] });
    }
    sent.push([table, rows]);
    return ok();
  };
  const result = await writeTestRun({ cache }, { token: 't', fetchImpl });
  assert.equal(result.ok, true);
  assert.match(result.schemaBehind, /^test_runs has no provision_seconds yet/);
  const [, [row]] = sent.find(([table]) => table === 'test_runs');
  assert.equal('provision_seconds' in row, false);
  assert.equal(row.type_checked_pct, 50);
  assert.equal(row.cost_usd, '0.270');
  assert.equal(wrapperRow(JSON.parse(fs.readFileSync(cache, 'utf8'))).provision_seconds, 51);
});

test('the backfill prices from createTime too', () => {
  assert.deepEqual(buildCost('b', () => `${DESCRIBE}\tE2_HIGHCPU_32\n`), { buildSeconds: 150, provisionSeconds: 51, costUsd: 0.27 });
  assert.deepEqual(buildCost('b', () => `${DESCRIBE}\tE2_HIGHCPU_8\n`), { buildSeconds: 150, provisionSeconds: 51, costUsd: 0.067 }, 'the machine the build ran on, not the setting');
  assert.deepEqual(buildCost('b', () => DESCRIBE), { buildSeconds: 150, provisionSeconds: 51, costUsd: null }, 'no machine read: no price');
  assert.deepEqual(buildCost(null, () => DESCRIBE), { buildSeconds: null, provisionSeconds: null, costUsd: null });
  assert.deepEqual(buildCost('b', () => { throw new Error('gone'); }), { buildSeconds: null, provisionSeconds: null, costUsd: null });
});

test('the backfill loads a run into a test_runs still without provision_seconds (#1450, C6)', async () => {
  const summary = { commit: 'a95f3d39', branch: 'fix/1029-x', verdict: 'PASSED', typeChecked: { checked: 1, total: 2, pct: 50 } };
  const run = runRow(summary, { runId: '2026-10-22T02-48-09Z_fix-1029-x_a95f3d39_496eaa', source: 'backfill', pr: 1427, recordedAt: '2026-10-22T03:00:00.000Z', buildSeconds: 150, provisionSeconds: 51, costUsd: 0.27 });
  assert.equal(run.provision_seconds, 51);
  const sent = [];
  const ok = (body = {}) => ({ ok: true, status: 200, text: async () => JSON.stringify(body), json: async () => body });
  const fetchImpl = async (url, init) => {
    const rows = JSON.parse(init.body).rows;
    if (rows.some((r) => 'provision_seconds' in r.json)) {
      return ok({ insertErrors: [{ index: 0, errors: [{ reason: 'invalid', location: 'provision_seconds', message: 'no such field: provision_seconds.' }] }] });
    }
    sent.push([url.split('/tables/')[1].split('/')[0], rows]);
    return ok();
  };
  const result = await writeBackfillRun(run, { token: 't', fetchImpl });
  assert.equal(result.n, 1);
  assert.match(result.schemaBehind, /^test_runs has no provision_seconds yet \(bash rational-trains\/quality\/setup\.sh --tables adds it\)/);
  assert.equal(sent.length, 1);
  const [[table, [{ insertId, json }]]] = sent;
  assert.equal(table, 'test_runs');
  assert.equal(insertId, `${run.run_id}:backfill`);
  assert.equal('provision_seconds' in json, false);
  assert.equal(json.type_checked_pct, 50);
  assert.equal(json.cost_usd, run.cost_usd);
  const whole = [];
  const plain = await writeBackfillRun(run, { token: 't', fetchImpl: async (url, init) => (whole.push(...JSON.parse(init.body).rows), ok()) });
  assert.deepEqual([plain.n, plain.schemaBehind, whole[0].json.provision_seconds], [1, null, 51]);
});
