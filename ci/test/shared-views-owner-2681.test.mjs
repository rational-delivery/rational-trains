import { REPO } from '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { NO_BILLING_ROWS } from '../../lib/config.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { rtVersion } from '../../lib/version.mjs';
import { BILLING_VIEWS } from '../../quality/billing.mjs';
import { IDENTITY, installViews, LEGACY_KEY, VIEWS } from '../../quality/journal-install.mjs';
import { journalTables, tableSchema } from '../../quality/sqlite-schema.mjs';
import { migrateMachine } from '../../train/update-migrate.mjs';
import { denying, fakeTables, standIn, withRows } from './fixtures/bigquery-tables.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-views-2681-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const tmp = (/** @type {string} */ name) => fs.mkdtempSync(path.join(dir, `${name}-`));
// The machine step reads systemctl and the crontab, setup.sh bq, both gcloud: stand-ins first on PATH.
const BIN = tmp('bin');
for (const [name, body] of Object.entries({ systemctl: 'exit 0', crontab: 'exit 0', bq: 'exit 0', gcloud: 'echo stand-in-token' })) fs.writeFileSync(path.join(BIN, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
const PATH = `${BIN}${path.delimiter}${process.env.PATH}`;
process.env.PATH = PATH;

const FIRST = 'example-owner/first-product';
const OWNERS = `${FIRST}'s, this journal's first deployment, which alone replaces them: its next activation, or bash rational-trains/quality/setup.sh --views in its checkout`;
const BILLED = 'example-project.cost_export.gcp_billing_export_v1_0A';
const LEGACY_TYPE = { INT64: 'INTEGER', FLOAT64: 'FLOAT', BOOL: 'BOOLEAN' };
/** The journal's tables as tables.get answers them. */
const tablesThere = () => Object.fromEntries(journalTables().map((t) => [t, { type: 'TABLE', schema: { fields: tableSchema(t).map((f) => ({ ...f, type: LEGACY_TYPE[f.type] ?? f.type })) } }]));
const identity = (value = FIRST) => ({ key: LEGACY_KEY, value, recorded_at: '2026-11-11T10:00:00.000Z', repo: value });
const view = (query, version = '0_8_9') => ({ type: 'VIEW', view: { query }, labels: { rt_version: version } });
const viewsOf = (fetchImpl, o = {}) => installViews({ env: { ...process.env, RT_QUALITY_OFF: '0', HOME: tmp('home') }, token: 't', fetchImpl, version: '0.8.9', log: () => {}, pause: async () => {}, billing: null, ...o });
const madeViews = (tables) => Object.fromEntries(Object.entries(tables).filter(([, t]) => t.type === 'VIEW'));

/** One deployment's activation: the machine step, its journal steps real children on `bq`'s dataset, its installers stood in. */
function activate(bq, env) {
  const home = tmp('activation');
  const product = path.join(home, 'product');
  fs.mkdirSync(product);
  const run = (cmd, args, o) => {
    if (args[0]?.endsWith('journal-install.mjs')) return spawnSync(cmd, args, { env: { ...o.env, RT_PRODUCT_ROOT: systemRoot() }, encoding: 'utf8' });
    return { status: 0, stdout: '{"ok":true,"did":[],"left":[]}\n', stderr: '', error: null };
  };
  const version = String(rtVersion());
  return migrateMachine({ from: version, to: version, env: { ...process.env, ...bq.env, HOME: home, RT_PRODUCT_ROOT: product, RT_BILLING_EXPORT: 'none', ...env }, run });
}

// protects: [2681-ed133b] a second deployment's activation rewriting the first's views, at one version with another time zone, and nobody told (process)
test('[2681-ed133b] the second deployment\'s activation leaves every view of the first as it was, another time zone and rows with no repo or not, and names whose they are', { skip: process.platform !== 'linux' && 'the machine step lays systemd units on Linux' }, () => {
  const tables = tablesThere();
  tables.cars.streamingBuffer = { estimatedRows: '1' };
  const bq = standIn(tmp('bq'), { tables, rows: { cars: [{ pr: 1 }] } });
  const first = { RT_DEPLOYMENT: '', RT_TIME_ZONE: 'Asia/Tokyo' };
  const own = activate(bq, first);
  assert.ok(own.did.some((d) => d.includes(`: ${VIEWS.length} made, 0 unchanged`)), JSON.stringify(own));
  const made = madeViews(bq.tables());
  assert.deepEqual(Object.keys(made).sort(), [...VIEWS].sort());
  assert.match(made.v_dora_deploys.view.query, /'Asia\/Tokyo'/);
  assert.equal(bq.rows().cars[0].repo, undefined, 'the buffered row still lacks repo');

  const r = activate(bq, { RT_DEPLOYMENT: 'second', RT_REPO_NAME: 'second-product', RT_TIME_ZONE: 'America/New_York' });
  assert.deepEqual(madeViews(bq.tables()), made, 'each view, its etag and its label as they were');
  const said = `${VIEWS.length} kept as they are, ${OWNERS.replace(FIRST, REPO)}`;
  assert.ok(r.did.some((d) => d.endsWith(`: 0 made, 0 unchanged; ${said}`)), r.did.join('\n'));
  assert.ok(!r.left.some((l) => l.includes("the journal's views")), r.left.join('\n'));

  activate(bq, { ...first, RT_TIME_ZONE: 'Europe/Prague' });
  assert.match(bq.tables().v_dora_deploys.view.query, /'Europe\/Prague'/, 'the first still changes its own at the same version');
});

// protects: [2681-1b8631] the first deployment, a name of its own or not, locked out of its own views (integration)
test('[2681-1b8631] the first deployment replaces its own views at a newer version, and at the same one with a changed query', async () => {
  const names = ['cars_latest', 'findings_latest'];
  for (const [deployment, recorded] of [[null, REPO], ['named', REPO.toUpperCase()]]) {
    const fake = fakeTables({ ...tablesThere(), cars_latest: view('SELECT older', '0_8_8'), findings_latest: view('SELECT changed') });
    const r = await viewsOf(withRows(fake, { [IDENTITY]: [identity(recorded)] }).fetchImpl, { deployment, names });
    assert.deepEqual([r.ok, fake.writes('PATCH').map((w) => w.table)], [true, names], String(deployment));
    assert.match(r.did[0], /: 2 made, 0 unchanged$/);
  }
});

// protects: [2681-6974e8] a missing view left missing by whoever finds it, or one the second makes filing the first's rows under its own name (integration)
test('[2681-6974e8] a missing view is made by either deployment, a NULL repo filed under the recorded one, and a view there is kept at any version', async () => {
  for (const [recorded, deployment] of [[FIRST, 'second'], [REPO, null]]) {
    const fake = fakeTables({ ...tablesThere(), cars_latest: view('SELECT older', '0_7_1') });
    const lines = [];
    const r = await viewsOf(withRows(fake, { [IDENTITY]: [identity(recorded)], cars: [{ pr: 1 }] }).fetchImpl, { deployment, names: ['cars_latest', 'findings_latest'], log: (l) => lines.push(l) });
    assert.equal(r.ok, true, r.left.join('\n'));
    assert.deepEqual(fake.writes('POST').map((w) => w.table), ['findings_latest']);
    assert.ok(fake.tables.findings_latest.view.query.includes(`COALESCE(repo, '${recorded}')`), fake.tables.findings_latest.view.query);
    if (recorded === REPO) continue;
    assert.equal(fake.tables.cars_latest.view.query, 'SELECT older');
    assert.deepEqual(lines.filter((l) => l.startsWith('KEEP')), [`KEEP  1 of 2 views kept as they are: they are ${OWNERS}`]);
  }
});

// protects: rt upgrade running the views of a journal that is another deployment's, or passing over a deployment's own (integration)
test('--diff names the repository whose the views are where it is another, and nothing where they are its own', async () => {
  const plan = async (recorded) => {
    const fake = fakeTables({ ...tablesThere(), cars_latest: view('SELECT older') });
    const r = await viewsOf(withRows(fake, { [IDENTITY]: recorded }).fetchImpl, { diff: true, names: ['cars_latest'] });
    return [r.ok, r.owner, fake.writes()];
  };
  assert.deepEqual([await plan([identity()]), await plan([identity(REPO)]), await plan([])], [[true, FIRST, []], [true, undefined, []], [true, undefined, []]]);
});

// protects: a view the first deployment makes between the second's read and its write, replaced by the second's retry (integration)
for (const [when, before] of [['before', [identity()]], ['in between too', []]]) {
  test(`a view the first deployment makes between the second's read and its insert is kept by the retry, at the same version with another query, its identity recorded ${when}`, async () => {
    const fake = fakeTables(tablesThere());
    const journal = withRows(fake, { [IDENTITY]: before });
    let raced = false;
    const fetchImpl = async (input, init = {}) => {
      if (init.method === 'POST' && String(input).endsWith('/tables') && !raced) {
        raced = true;
        journal.rows[IDENTITY] = [identity()];
        await journal.fetchImpl(input, { ...init, body: JSON.stringify({ ...JSON.parse(String(init.body)), ...view('SELECT the first') }) });
      }
      return journal.fetchImpl(input, init);
    };
    const r = await viewsOf(fetchImpl, { deployment: 'second', names: ['v_costs'] });
    assert.deepEqual([r.ok, fake.tables.v_costs.view.query], [true, 'SELECT the first'], r.left.join('\n'));
    assert.deepEqual(fake.writes().map((w) => [w.method, w.status]), [['POST', 200], ['POST', 409]], 'the refused insert, and no write after it');
    assert.ok(r.did[0].endsWith(`: 0 made, 0 unchanged; 1 kept as they are, ${OWNERS}`), `${r.did[0]}: no word on this deployment's bill`);
  });
}

// protects: [2681-0ebfc0] a journal with nobody recorded, or an identity not read, taken for owned or for free (integration)
test('[2681-0ebfc0] with no legacy_repo, or one that cannot be read, the guard and the replacing are as before', async () => {
  const names = ['cars_latest'];
  const run = async (rows, denied, deployment) => {
    const fake = fakeTables({ ...tablesThere(), cars_latest: view('SELECT other') });
    const r = await viewsOf(denying(withRows(fake, rows).fetchImpl, denied), { deployment, names });
    return { r, writes: fake.writes().map((w) => w.table) };
  };
  const nulls = { cars: [{ pr: 1 }] };
  const UNREAD = "key = 'legacy_repo'";
  for (const denied of [undefined, UNREAD]) {
    const held = await run(nulls, denied, 'second');
    assert.deepEqual([held.r.ok, held.r.refused, held.writes], [true, true, []], String(denied));
    assert.match(held.r.left[0], /none made: this deployment names itself \(RT_DEPLOYMENT=second\), and the journal holds rows with no repo \(in cars\)/);
  }
  for (const deployment of ['second', null]) {
    assert.deepEqual((await run({}, undefined, deployment)).writes, names, `${deployment}: nobody recorded, so replaced`);
    const unread = await run({}, UNREAD, deployment);
    assert.deepEqual([unread.r.ok, unread.writes], [false, []], String(deployment));
    assert.match(unread.r.left[0], /the journal's views in `example_dataset`: not read \(.*403 Access Denied/);
  }
});

// protects: setup.sh's own guard refusing, on rows with no repo, what the installer would allow (process)
test('setup.sh --views with a recorded owner and buffered rows with no repo: the views there kept, a missing one made, the owner named', () => {
  const bq = standIn(tmp('setup'), { tables: { ...tablesThere(), cars_latest: view('SELECT the first') }, rows: { [IDENTITY]: [identity()], cars: [{ pr: 1 }] } });
  const r = spawnSync('bash', [path.join(systemRoot(), 'quality/setup.sh'), '--views', 'cars_latest', 'findings_latest'], { env: { ...process.env, ...bq.env, PATH, RT_DEPLOYMENT: 'second' }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual([bq.made(), bq.tables().cars_latest.view.query], [['findings_latest'], 'SELECT the first']);
  assert.ok(r.stdout.includes(`KEEP  1 of 2 views kept as they are: they are ${OWNERS}\n`), r.stdout);
});

// protects: the first's billing views described by the second's setting, or its export's failure stopping the second's step (integration)
test("the installation says nothing of the kept billing views' bill, asks nothing of this deployment's export for them, and names the ones it made", async () => {
  const reads = (/** @type {string} */ v) => view(`SELECT * FROM \`example-project.other_export.t\` -- ${v}`);
  const run = async (there) => {
    const fake = fakeTables({ ...tablesThere(), ...Object.fromEntries(there.map((v) => [v, reads(v)])) });
    const lines = [];
    const r = await viewsOf(withRows(fake, { [IDENTITY]: [identity()] }).fetchImpl, { deployment: 'second', names: [...BILLING_VIEWS], billing: BILLED, log: (l) => lines.push(l) });
    return { r, lines, fake };
  };
  const all = await run([...BILLING_VIEWS]);
  assert.ok(all.r.did[0].endsWith(`: 0 made, 0 unchanged; 2 kept as they are, ${OWNERS}`), all.r.did[0]);
  assert.doesNotMatch([...all.lines, ...all.r.did].join('\n'), /the cost views|RT_BILLING_EXPORT/);
  assert.ok(!all.fake.requests.some((q) => q.table === BILLED.split('.')[2]), 'the export is not probed');

  const one = await run(['v_costs']);
  assert.match(one.r.did[0], /; the cost views made here \(v_gemini_reconcile\) say the cost is not read: RT_BILLING_EXPORT names \S+, which is not read: no such table$/);
  assert.ok(one.fake.tables.v_gemini_reconcile.view.query.includes(NO_BILLING_ROWS));
  assert.deepEqual(one.fake.tables.v_costs.view, reads('v_costs').view);
});
