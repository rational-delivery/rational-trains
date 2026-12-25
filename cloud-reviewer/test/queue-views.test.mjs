import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CALL_LIMIT_MS, limitOf, PR_HEAD_FIELDS, releaseCar } from '../../train/release-queue.mjs';
import { systemPrefix } from '../../lib/system-root.mjs';
import { releaseFiles } from '../../train/release-files.mjs';
import { stopLine, viewsStep, VIEWS_STEP } from '../../train/queue-views.mjs';
import { dryRunAll, selectFor } from '../../quality/check-views/queries.mjs';
import { pinZone } from '../../quality/check-views/fixture.mjs';
import { PENDING_COLUMNS } from '../../quality/check-views/unchanged.mjs';

// The made-up product's release files are where the fixture's facts name them.
const RF = releaseFiles();
const GENERATOR = RF.generate?.at(-1) ?? '';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CHECKER = path.join(ROOT, 'quality/check-views.mjs');
const TABLES = fs.readdirSync(path.join(ROOT, 'quality/schema')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
const VIEWS = pinZone(Object.fromEntries(fs.readdirSync(path.join(ROOT, 'quality/views')).filter((f) => f.endsWith('.sql')).map((f) => [f.slice(0, -4), fs.readFileSync(path.join(ROOT, 'quality/views', f), 'utf8')])));
const bigQuery = (code, message) => new Error(`{ "error": { "code": ${code}, "message": "${message}", "errors": [ { "reason": "invalidQuery" } ] } }`);
const textOf = (sql) => (typeof sql === 'string' ? sql : sql.bigquery);

async function checker(files, plan, sql = VIEWS) {
  const out = [];
  const count = { failed: 0, held: 0 };
  const all = new Set([...TABLES, ...Object.keys(sql)]);
  const have = new Map(PENDING_COLUMNS.flatMap((e) => [...e.columns, ...e.views]).map((n) => [n, all]));
  const say = (ok, line) => {
    if (!ok) count.failed += 1;
    out.push(`${ok ? 'OK  ' : 'FAIL'}  ${line}`);
  };
  const hold = (line) => {
    count.held += 1;
    out.push(`HOLD  ${line}`);
  };
  await dryRunAll(selectFor(files), { sql, tables: TABLES, haveRepo: all, have, keyed: [], plan, say, hold, note: (l) => out.push(l) });
  return { stdout: out.join('\n'), status: count.failed ? 1 : count.held ? 2 : 0 };
}

async function queue(files, ran = { stdout: '', status: 0 }, { top = '/r', exists = () => false } = {}) {
  const calls = [];
  const lines = [];
  const steps = [];
  const limits = [];
  const sh = (cmd, args, opts) => {
    calls.push([cmd, ...args]);
    limits.push(limitOf(cmd, args, opts));
    if (cmd === 'git') return `${top}\n`;
    if (ran.status) throw Object.assign(new Error(`Command failed: node ${args[0]}`), ran);
    return ran.stdout;
  };
  const step = async (name, fn) => {
    steps.push(name);
    try {
      return await fn();
    } catch (error) {
      throw new Error(`${name}: ${error.message}`);
    }
  };
  const error = await viewsStep({ files, step, sh, log: (l) => lines.push(l), exists }).then(() => null, (e) => e);
  return { calls, limits, lines, steps, error };
}

// protects: #1480 the queue's new step costing a car with no SQL anything, or stopping it
test('a car that changes no view or registered query runs no dry run: one line', async () => {
  const r = await queue(['src/app.js', 'docs/designs/quality-metrics.md', 'quality/check-views/trains.mjs', 'quality/views-sqlite/v_trains.sql']);
  assert.deepEqual([r.calls, r.steps, r.lines, r.error], [[], [], ['== BigQuery: the car changes no view or registered query: no dry run'], null]);
});

// protects: #1480 the step matching paths of the wrong root, or running this checkout's checker instead of the merged tree's
test("the system at the root and a product's rational-trains/: the merged tree's checker, on system-relative files", async () => {
  const root = await queue(['quality/views/v_trains.sql', 'train/ingest.mjs', 'src/app.js']);
  assert.deepEqual(root.calls, [['git', 'rev-parse', '--show-toplevel'], ['node', '/r/quality/check-views.mjs', '--dry-run-only', '--for', 'quality/views/v_trains.sql', 'train/ingest.mjs']]);
  assert.deepEqual(root.steps, [VIEWS_STEP]);
  const exists = (f) => f === '/p/rational-trains/quality/check-views.mjs';
  const product = await queue(['rational-trains/quality/views/v_trains.sql', 'rational-trains/train/ingest.mjs', 'quality/views/own.sql', 'src/app.js'], undefined, { top: '/p', exists });
  assert.deepEqual(product.calls.at(-1), ['node', '/p/rational-trains/quality/check-views.mjs', '--dry-run-only', '--for', 'quality/views/v_trains.sql', 'train/ingest.mjs']);
  const own = await queue(['quality/views/own.sql', 'train/ingest.mjs'], undefined, { top: '/p', exists });
  assert.deepEqual([own.calls, own.steps, own.lines], [[['git', 'rev-parse', '--show-toplevel']], [], ['== BigQuery: the car changes no view or registered query of the system: no dry run']]);
});

// protects: a slow BigQuery day stopping the release at the limit of an ordinary node call (unit)
test("[2333-00b5dd] the checker's call has the views' own limit, longer than any other node call's", async () => {
  const { calls, limits } = await queue(['quality/check-views.mjs']);
  assert.deepEqual(calls.map((c) => c[0]), ['git', 'node']);
  assert.equal(limits[1], CALL_LIMIT_MS.views);
  const args = ['quality/check-views.mjs', '--dry-run-only'];
  assert.equal(limitOf('node', args, { limit: 'views' }), CALL_LIMIT_MS.views);
  for (const opts of [undefined, {}]) assert.equal(limitOf('node', args, opts), CALL_LIMIT_MS.other);
  assert.ok(CALL_LIMIT_MS.views > CALL_LIMIT_MS.other);
});

// protects: #1480 the builders the gate, railgun and PR-size checks run, and ingest's wrapper, left out of a car's dry run
test("a changed file selects the queries it defines: the gate, railgun and PR-size builders and ingest's latestSql wrapper", () => {
  const names = (file) => selectFor([file]).queries.map((q) => `${q.file} ${q.name}`);
  assert.ok(names('quality/journal-check.mjs').includes('quality/journal-check.mjs gateSql'));
  assert.deepEqual(names('quality/railgun-check.mjs'), ['quality/railgun-check.mjs railgunSql']);
  assert.deepEqual(names('quality/pr-size-check.mjs'), ['quality/pr-size-check.mjs prSizeSql']);
  assert.deepEqual(names('train/ingest.mjs'), ['train/ingest.mjs latestSql']);
  assert.deepEqual([...selectFor(['quality/views/v_trains.sql', 'quality/views/v_cars.sql']).views], ['v_trains', 'v_cars']);
  assert.equal(selectFor(['quality/check-views/queries.mjs']), null, 'the registry changed: everything');
});

// protects: #1329 a view that plans on SQLite and not on BigQuery merging, found only at the close-out
test("#1329: a car that changes v_trains as #1329 did is stopped with BigQuery's message; the fixed file passes", async () => {
  const sum = 'No matching signature for aggregate function SUM Argument types: STRUCT<repo STRING, pr INT64, unverified INT64> Signature: SUM(INT64) at [134:12]';
  const plan = async (sql) => {
    if (/SUM\(unverified\)/.test(textOf(sql))) throw bigQuery(400, sum);
  };
  const broken = { ...VIEWS, v_trains: VIEWS.v_trains.replaceAll('unverified_rounds', 'unverified') };
  const ran = await checker(['quality/views/v_trains.sql'], plan, broken);
  const r = await queue(['quality/views/v_trains.sql'], ran);
  assert.equal(r.error?.message, `${VIEWS_STEP}: BigQuery refused the car's SQL: FAIL  v_trains: ${sum}`);
  const fixed = await queue(['quality/views/v_trains.sql'], await checker(['quality/views/v_trains.sql'], plan));
  assert.deepEqual([fixed.error, fixed.lines], [null, ['OK    v_trains: dry run over its changed files']]);
});

// protects: #1332 a query a module builds, wrong on BigQuery alone, merging untested
test("#1332: a car that changes train/ingest.mjs's query with an untyped NULL is stopped the same way; a table not made yet waits", async () => {
  const union = 'Column 3 in UNION ALL has incompatible types: STRING, INT64 at [4:1]';
  const ran = await checker(['train/ingest.mjs'], async (sql) => {
    if (textOf(sql).includes('train_inputs')) throw bigQuery(400, union);
  });
  const r = await queue(['train/ingest.mjs'], ran);
  assert.equal(r.error?.message, `${VIEWS_STEP}: BigQuery refused the car's SQL: FAIL  train/ingest.mjs latestSql: ${union}`);
  const waits = await checker(['train/ingest.mjs'], async () => {
    throw bigQuery(404, 'Not found: Table example-project:example_dataset.train_inputs was not found in location EU');
  });
  const w = await queue(['train/ingest.mjs'], waits);
  assert.deepEqual([w.error, w.lines], [null, ['WAIT  train/ingest.mjs latestSql: its table train_inputs is not created yet (the activation\'s machine step after the release (journal-install.mjs --tables, then --views) makes it): not checked']]);
});

// protects: #1572 a hold that does not say whether BigQuery was slow or could not be reached
test('a dry run with no answer after its retry holds the car, and the hold says so', async () => {
  const ran = await checker(['quality/railgun-report.mjs'], async (sql) => {
    if (textOf(sql).includes('v_railgun_trains')) throw new Error('no answer within 120 s, asked twice');
  });
  const r = await queue(['quality/railgun-report.mjs'], ran);
  const held = [1, 2].map((i) => `HOLD  quality/railgun-report.mjs trainsSql [${i}/2]: BigQuery gave no answer about the SQL: no answer within 120 s, asked twice`);
  assert.equal(r.error?.message, `${VIEWS_STEP}: BigQuery could not be asked, so the car is held, never passed unchecked: ${held.join('; ')}`);
});

const run = (env) => spawnSync(process.execPath, [CHECKER, '--dry-run-only', '--for', 'quality/views/v_trains.sql'], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, ...env }, timeout: 60_000 });

// protects: #1480 a car merged with nothing checked because no token was there, or the step crashing on a SQLite journal
test('no token: the real checker exits 2 and the car is held with the reason; a SQLite journal: one line, and the step passes', async () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-views-path-'));
  const none = run({ PATH: empty, RT_GCP_PROJECT: 'example-project' });
  fs.rmSync(empty, { recursive: true, force: true });
  assert.equal(none.status, 2, none.stdout + none.stderr);
  const held = await queue(['quality/views/v_trains.sql'], none);
  assert.match(held.error?.message ?? '', /: BigQuery could not be asked, so the car is held, never passed unchecked: HOLD {2}BigQuery could not be asked \(gcloud gave no access token/);
  const sqlite = run({ RT_GCP_PROJECT: 'none' });
  assert.equal(sqlite.status, 0, sqlite.stderr);
  const passed = await queue(['quality/views/v_trains.sql'], sqlite);
  assert.deepEqual([passed.error, passed.lines], [null, ['NOTE  this journal is SQLite (RT_GCP_PROJECT=none): its views are the SQLite twins, checked offline by node rational-trains/quality/sqlite-views.mjs --check']]);
  assert.match(stopLine(new Error('node quality/check-views.mjs did not finish within 300 s and was stopped')), /held, never passed unchecked: node quality\/check-views\.mjs did not finish/);
});

const released = (n) => ({
  VERSION: `0.1.${n}.0\n`,
  [RF.manifest]: `{\n  "name": "app",\n  "version": "0.1.${n}"\n}\n`,
  [RF.generated]: `["0.1.${n}"]\n`,
  'CHANGELOG.md': `# Changelog\n\n<!-- new entries go directly below this line -->\n${[n, 10].slice(0, n - 9).map((v) => `\n## 0.1.${v} — 2026-10-08\n\n- v${v}\n`).join('')}`,
  [RF.client]: `<!--\n  rules\n-->\n${[n, 10].slice(0, n - 9).map((v) => `\n## 0.1.${v}\n\nV${v}.\n`).join('')}`,
  [GENERATOR]: `import fs from 'node:fs';\nconst v = fs.readFileSync('VERSION', 'utf8').trim().split('.').slice(0, 3).join('.');\nfs.writeFileSync(${JSON.stringify(RF.generated)}, JSON.stringify([v]) + '\\n');\n`,
});

/** @returns {{ dir: string, work: string, sh: Function, calls: string[][] }} */
function carRepo(checked) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-views-')));
  const work = path.join(dir, 'work');
  const git = (...a) => execFileSync('git', a, { cwd: work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const put = (files) => {
    for (const [f, t] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(work, f)), { recursive: true });
      fs.writeFileSync(path.join(work, f), t);
    }
  };
  execFileSync('git', ['init', '-q', '--bare', 'origin.git'], { cwd: dir });
  fs.mkdirSync(work);
  for (const a of [['init', '-q', '-b', 'main'], ['config', 'user.email', 't@t'], ['config', 'user.name', 't']]) git(...a);
  put(released(10));
  for (const a of [['add', '-A'], ['commit', '-qm', 'base'], ['remote', 'add', 'origin', path.join(dir, 'origin.git')], ['push', '-q', 'origin', 'main'], ['checkout', '-qb', 'car']]) git(...a);
  put({ ...released(11), 'quality/views/v_x.sql': 'CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.v_x` AS\nSELECT 1 AS x\n' });
  for (const a of [['add', '-A'], ['commit', '-qm', 'car']]) git(...a);
  const calls = [];
  let pushed = null;
  const sh = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === 'node' && args[0] === path.join(work, 'quality/check-views.mjs')) return checked();
    if (cmd === `${systemPrefix()}ci/cloud-test.sh` || cmd === 'node') return '';
    if (cmd === 'git' && args[0] === 'push') {
      pushed = git('rev-parse', 'HEAD').trim();
      return '';
    }
    if (cmd !== 'gh') return git(...args);
    if (args.includes(PR_HEAD_FIELDS)) return JSON.stringify({ headRefName: 'car', headRefOid: git('rev-parse', 'HEAD').trim(), title: 'v0.1.11.0 feat: ours (#9)' });
    if (args.includes('headRefName')) return 'car\n';
    if (args.includes('headRefOid')) return `${pushed}\n`;
    return args.includes('state') ? 'MERGED\n' : args.includes('title') ? 'v0.1.11.0 feat: ours (#9)\n' : '';
  };
  return { dir, work, sh, calls };
}

// protects: #1480 a changed view merged before BigQuery planned it, or a dry run of the queue asking BigQuery
test("the queue dry-runs a car's changed view after the tree's tests and before the merge; a FAIL stops it; --dry-run asks nothing", async () => {
  const fail = () => {
    throw Object.assign(new Error('Command failed'), { status: 1, stdout: 'FAIL  v_x: Syntax error: Unexpected end of script at [2:12]\n' });
  };
  for (const [checked, dryRun] of [[() => 'OK    v_x: dry run over its changed files\n', false], [fail, false], [fail, true]]) {
    const r = carRepo(checked);
    const before = process.cwd();
    process.chdir(r.work);
    try {
      const out = await releaseCar({ pr: 9, dryRun, releaseDate: () => '2026-10-08', sh: r.sh, log: () => {}, recordImpl: async () => {} }).catch((e) => e);
      const order = r.calls.map((c) => c.slice(0, 3).join(' '));
      const asked = order.indexOf(`node ${path.join(r.work, 'quality/check-views.mjs')} --dry-run-only`);
      const tested = r.calls.findIndex((c) => c[0] === `${systemPrefix()}ci/cloud-test.sh`);
      if (dryRun) assert.deepEqual([out.dryRun, asked], [true, -1]);
      else if (checked === fail) assert.deepEqual([out.message, order.includes('gh pr merge')], [`${VIEWS_STEP}: BigQuery refused the car's SQL: FAIL  v_x: Syntax error: Unexpected end of script at [2:12]`, false]);
      else assert.deepEqual([out.version, tested >= 0 && tested < asked, asked < order.indexOf('gh pr merge')], ['0.1.11.0', true, true], `${out.stack ?? ''}\n${order.join('\n')}`);
    } finally {
      process.chdir(before);
      fs.rmSync(r.dir, { recursive: true, force: true });
    }
  }
});
