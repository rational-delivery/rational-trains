import { NAMES_ENV, REPO } from '../../lib/test-names.mjs';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { body, FIRST_REPO, none, structs, trainKey } from '../../quality/check-views/fixture.mjs';
import { approxColumns, asFiles, compareView, readsOf } from '../../quality/check-views/unchanged.mjs';
import { crossReviewCases, doubled, latestRepoSql, latestRepoWant, ofRepo, SECOND_REPO, secondOf } from '../../quality/check-views/repo.mjs';
import { repoPending } from '../../quality/check-views.mjs';
import { scorecardInvariantsSql } from '../../quality/check-views/scorecard.mjs';
import { trainsLatestInvariantsSql } from '../../quality/check-views/trains.mjs';
import { TABLES } from '../../quality/journal-check.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';
import { standIn } from '../../ci/test/fixtures/bigquery-tables.mjs';

const root = productRoot();
const VIEWS = path.join(systemRoot(), 'quality/views');
const sql = Object.fromEntries(
  fs
    .readdirSync(VIEWS)
    .filter((f) => f.endsWith('.sql'))
    .map((f) => [f.replace(/\.sql$/, ''), fs.readFileSync(path.join(VIEWS, f), 'utf8')]),
);
const code = (name) => body(sql[name]).replace(/--[^\n]*/g, '');
const clauses = (text, open) => [...text.matchAll(open)].map((m) => m[1]);
const PARTITIONS = /PARTITION BY ([\s\S]*?)(?:ORDER BY|\))/g;
const GROUPS = /GROUP BY ([^\n]+)/g;
const LATEST = Object.keys(sql).filter((n) => n.endsWith('_latest'));
const TOTALS = { reviewer_discounts: "a price list, no repository's", v_gemini_reconcile: "our estimate against the project's one bill" };
const TOTAL_GROUPS = { v_costs: ['day, item'] };

test('#1639 every *_latest view partitions by the repository with its old key, and serves it', () => {
  assert.ok(LATEST.length >= 20, 'the journal has its latest views');
  for (const name of LATEST) {
    const text = code(name);
    const keys = [...clauses(text, PARTITIONS), ...clauses(text, GROUPS)];
    assert.ok(keys.length > 0, `${name} folds by something`);
    for (const key of keys) assert.match(key, /\brepo\b/, `${name}: its key "${key.trim()}" names the repository`);
    assert.match(text, /COALESCE\((?:\w+\.)?repo, '\{\{repo\}\}'\)/, `${name}: a row with no repo is the configured repository's`);
  }
});

test('#1639 every view over them carries repo and joins, groups and compares on it', () => {
  for (const name of Object.keys(sql).filter((n) => !n.endsWith('_latest'))) {
    const text = code(name);
    if (TOTALS[name]) {
      assert.doesNotMatch(text, /\brepo\b/, `${name} is a total (${TOTALS[name]})`);
      continue;
    }
    assert.match(text, /\brepo\b/, `${name} carries the repository`);
    for (const list of clauses(text, /USING \(([^)]*)\)/g)) assert.match(list, /\brepo\b/, `${name}: USING (${list})`);
    for (const key of clauses(text, PARTITIONS)) assert.match(key, /\brepo\b/, `${name}: PARTITION BY ${key.trim()}`);
    for (const key of clauses(text, GROUPS).filter((g) => !(TOTAL_GROUPS[name] ?? []).includes(g.trim()))) assert.match(key, /\brepo\b/, `${name}: GROUP BY ${key.trim()}`);
    const lines = text.split('\n');
    lines.forEach((line, i) => {
      if (!/\bJOIN\b/.test(line) || /\bCROSS JOIN\b/.test(line) || /\bUSING\b/.test(line) || Object.keys(TOTALS).some((t) => line.includes(`.${t}\``))) return;
      const join = [line, ...lines.slice(i + 1).filter((_, k, rest) => rest.slice(0, k + 1).every((l) => /^\s*(ON|AND)\b/.test(l)))].join(' ');
      assert.match(join, /\brepo\b/, `${name}: ${line.trim()}`);
    });
    for (const [, alias] of text.matchAll(/CROSS JOIN `\{\{project\}\}\.\{\{dataset\}\}\.\w+` AS (\w+)/g)) assert.match(text, new RegExp(`\\b${alias}\\.repo = `), `${name}: its CROSS JOIN ${alias} is kept to one repository`);
  }
});

test('#1639 every fixture row carries its repository', () => {
  const types = { pr: 'INT64', title: 'STRING' };
  assert.equal(structs([{ pr: 1, title: 'a' }], types), `STRUCT(1 AS \`pr\`, 'a' AS \`title\`, '${FIRST_REPO}' AS \`repo\`)`);
  assert.equal(structs([{ pr: 1, title: 'a', repo: SECOND_REPO }], types), `STRUCT(1 AS \`pr\`, 'a' AS \`title\`, '${SECOND_REPO}' AS \`repo\`)`);
  assert.equal(structs([{ pr: 1, title: 'a', repo: null }], types), "STRUCT(1 AS `pr`, 'a' AS `title`, CAST(NULL AS STRING) AS `repo`)");
  assert.equal(structs([{ pr: 1 }], { pr: 'INT64', repo: 'STRING' }), `STRUCT(1 AS \`pr\`, '${FIRST_REPO}' AS \`repo\`)`, 'one repo column, never two');
  assert.match(none(types), /CAST\(NULL AS STRING\) AS `repo` LIMIT 0$/);
  assert.equal(FIRST_REPO, '{{repo}}', "the views' own spelling of the first deployment's repository");
});

test('#1639 --unchanged inlines the files whole, and wraps only the tables without the column', () => {
  const deep = asFiles('v_cars', sql, { tables: TABLES, haveRepo: new Set() });
  const names = deep.ctes.map((c) => c.split(' AS (')[0]);
  for (const view of ['cars_latest', 'car_events_latest', 'review_runs_latest', 'test_runs_latest', 'test_runs_cars', 'car_costs_latest']) assert.ok(names.includes(`f_${view}`), `v_cars's chain has ${view}`);
  assert.ok(names.indexOf('f_cars_latest') < names.indexOf('f_car_events_latest'), 'a view after what it reads');
  assert.ok(names.indexOf('f_test_runs_latest') < names.indexOf('f_test_runs_cars'));
  assert.ok(names.includes('t_cars') && names.includes('t_car_events'), 'a table without the column is wrapped');
  assert.match(deep.ctes.find((c) => c.startsWith('t_cars ')), /SELECT \*, CAST\(NULL AS STRING\) AS repo FROM `\{\{project\}\}\.\{\{dataset\}\}\.cars`/);
  assert.doesNotMatch([...deep.ctes, deep.select].join('\n'), /`\{\{project\}\}\.\{\{dataset\}\}\.(?!(cars|car_events|review_runs|test_runs|car_costs)`)\w+`/, 'no view read from the dataset');

  const after = asFiles('v_cars', sql, { tables: TABLES, haveRepo: new Set(TABLES) });
  assert.ok(!after.ctes.some((c) => c.startsWith('t_')), 'after --tables, the tables as they are');
  assert.match(after.ctes.join('\n'), /FROM `\{\{project\}\}\.\{\{dataset\}\}\.cars`/);

  const live = asFiles('v_trains', sql, { tables: TABLES, haveRepo: new Set(['trains_latest']), shallow: true });
  assert.deepEqual(
    live.ctes.map((c) => c.split(' AS (')[0]),
    readsOf(sql.v_trains)
      .filter((v) => v in sql)
      .sort()
      .map((v) => `l_${v}`),
    'shallow: only the views it reads, deployed',
  );
  assert.ok(live.ctes.includes(`l_v_cars AS (SELECT *, '{{repo}}' AS repo FROM \`{{project}}.{{dataset}}.v_cars\`)`), 'a deployed view without the column gets the first repository');
  assert.ok(live.ctes.includes('l_trains_latest AS (SELECT * FROM `{{project}}.{{dataset}}.trains_latest`)'), 'one with it is left as it is');
  assert.deepEqual(approxColumns(sql.v_tests_trend), ['median_vitest_seconds', 'median_wall_seconds']);
  assert.deepEqual(approxColumns(sql.v_cars), []);
});

test('#1639 --unchanged says what it compared, and how', async () => {
  const opts = (run) => ({ tables: TABLES, haveRepo: new Set(), other: 'the deployed view', run });
  const complex = new Error('Resources exceeded during query execution: Not enough resources for query planning - query is too complex.');
  const one = await compareView('v_cars', sql, opts(async () => [{ files_rows: '466', other_rows: '466', differ: '0', samples: null }]));
  assert.deepEqual(one, { ok: true, line: 'v_cars: unchanged against the deployed view, 466 rows' });
  const off = await compareView('v_cars', sql, opts(async () => [{ files_rows: '466', other_rows: '466', differ: '2', samples: '{"pr":1} (1 in the files, 0 in the other)' }]));
  assert.equal(off.ok, false);
  assert.match(off.line, /2 distinct row\(s\) differ against the deployed view.*\{"pr":1\}/);

  const asked = [];
  const split = await compareView('v_train_scorecard', sql, opts(async (q) => (asked.push(q), asked.length === 1 ? Promise.reject(complex) : [{ n: '47', h: '123' }])));
  assert.deepEqual(split, { ok: true, line: 'v_train_scorecard: unchanged against the deployed view, 47 rows (each side alone, by its fingerprint)' });
  assert.match(asked[2], /^WITH fresh AS \(\nSELECT \* FROM `\{\{project\}\}\.\{\{dataset\}\}\.v_train_scorecard`/, 'the deployed side is the deployed view');

  let n = 0;
  const shallow = await compareView('v_train_scorecard', sql, opts(async (q) => (++n <= 2 ? Promise.reject(complex) : [{ n: '47', h: q.includes('l_v_trains') || q.startsWith('WITH fresh') ? '9' : '8' }])));
  assert.deepEqual(shallow, { ok: true, line: 'v_train_scorecard: unchanged against the deployed view, 47 rows (each side alone, by its fingerprint; compared on its own, over the deployed views it reads)' });
  const differs = await compareView('v_tests_trend', sql, opts(async (q) => (q.includes('FULL OUTER JOIN') ? Promise.reject(complex) : [{ n: '19', h: q.includes('f_') || q.includes('t_test_runs') ? '1' : '2' }])));
  assert.deepEqual(differs, { ok: false, line: 'v_tests_trend: its rows differ from the deployed view (files 19 rows, the deployed view 19) (each side alone, by its fingerprint; approximate, not compared: median_vitest_seconds, median_wall_seconds)' });
  let waits = 0;
  const slow = await compareView('v_railgun_trains', sql, opts(async () => (++waits === 1 ? Promise.reject(new Error('query: not complete within 30 s')) : [{ n: '47', h: '5' }])));
  assert.equal(slow.line, 'v_railgun_trains: unchanged against the deployed view, 47 rows (each side alone, by its fingerprint)', 'a query not done in time is split like one too large to plan');
  await assert.rejects(compareView('v_cars', sql, opts(async () => Promise.reject(new Error('Access Denied')))), /Access Denied/, 'any other error is said, never a fallback');
});

test('#1639 a missing repo column is a wait, until every table and view has it', () => {
  const message = 'Unrecognized name: repo at [12:5]';
  assert.equal(repoPending(message, ['cars', 'v_cars'], new Set(['cars'])), true);
  assert.equal(repoPending(message, ['cars', 'v_cars'], new Set(['cars', 'v_cars'])), false, 'once all have it, a real error');
  assert.equal(repoPending('Syntax error: Unexpected keyword', ['cars'], new Set()), false);
});

test('#1639 the live invariants key a train by its repository once the view has one', () => {
  assert.match(trainsLatestInvariantsSql(true), /COUNT\(DISTINCT CONCAT\(repo, '#', CAST\(train_issue AS STRING\)\)\)/);
  assert.match(trainsLatestInvariantsSql(false), /COUNT\(DISTINCT train_issue\)/);
  assert.match(scorecardInvariantsSql(true), /COUNT\(DISTINCT CONCAT\(repo,/);
  assert.match(scorecardInvariantsSql(false), /COUNT\(DISTINCT train_issue\)/);
  assert.equal(trainKey(false), 'train_issue');
});

test('#1639 the second repository: a copy of the rows, a minute later, apart', () => {
  const c = { cars: [{ pr: 1, opened_at: '2026-10-20T10:00:00Z', at: '2026-10-15 12:00:00', day: '2026-10-21' }], discounts: [{ name: 'd' }], want: [1] };
  const second = secondOf(c, { keep: ['discounts', 'want'], shiftMs: 60_000 });
  assert.deepEqual(second.cars, [{ pr: 1, opened_at: '2026-10-20T10:01:00Z', at: '2026-10-15T12:01:00Z', day: '2026-10-21', repo: SECOND_REPO }]);
  assert.equal(second.discounts, c.discounts);
  const both = doubled(c, { keep: ['discounts', 'want'] });
  assert.deepEqual(both.cars, [c.cars[0], { ...c.cars[0], repo: SECOND_REPO }]);
  assert.deepEqual([both.discounts, both.want], [c.discounts, c.want]);
  assert.deepEqual(ofRepo([{ repo: 'a', x: 1 }, { repo: SECOND_REPO, x: 2 }], SECOND_REPO), [{ x: 2 }]);
  assert.notEqual(SECOND_REPO, REPO);

  const cross = crossReviewCases();
  assert.deepEqual(
    cross.together.findings.map((f) => [f.repo ?? 'first', f.reviewer, f.finding_id, f.place]),
    [
      ['first', 'sonnet', 'S1', 'src/a.js:10'],
      ['first', 'gemini', 'G1', 'src/b.js:50'],
      [SECOND_REPO, 'gemini', 'G1', 'src/a.js:12'],
    ],
  );
  assert.match(latestRepoSql(sql.cars_latest), /CAST\(NULL AS STRING\) AS `repo`[\s\S]*'fx-owner\/second-deployment' AS `repo`/);
  assert.deepEqual(latestRepoWant('a/first'), [
    ['a/first', 'first, newest'],
    [SECOND_REPO, 'second'],
  ]);
});

test('#1639 setup.sh makes the views only for the first deployment', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1639-bq-'));
  try {
    const log = path.join(dir, 'log.jsonl');
    const stand = `#!${process.execPath}\nconst fs = require('fs');\nlet input = '';\ntry { input = fs.readFileSync(0, 'utf8'); } catch {}\nfs.appendFileSync(process.env.BQ_LOG, JSON.stringify([process.argv.slice(2), input]) + '\\n');\n`;
    fs.writeFileSync(path.join(dir, 'bq'), stand, { mode: 0o755 });
    const setup = (args, extra = {}, unstamped = []) => {
      fs.rmSync(log, { force: true });
      const journal = standIn(fs.mkdtempSync(path.join(dir, 'journal-')), { tables: {}, unstamped });
      const env = { ...process.env, ...NAMES_ENV, ...journal.env, BQ_LOG: log, PATH: `${dir}:${process.env.PATH}`, ...extra };
      if (!('RT_DEPLOYMENT' in extra)) delete env.RT_DEPLOYMENT;
      const r = spawnSync('bash', [path.join(systemRoot(), 'quality/setup.sh'), ...args], { env, encoding: 'utf8', timeout: 60_000 });
      const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
      return { ...r, calls, asked: journal.requests(), views: journal.made() };
    };
    const first = setup(['--views', 'cars_latest']);
    assert.equal(first.status, 0, first.stdout + first.stderr);
    const sent = first.asked.find((q) => q.method === 'POST' && q.table === 'cars_latest');
    assert.ok(sent, 'the view went out');
    assert.ok(sent.body.view.query.includes(`COALESCE(repo, '${REPO}')`), 'rendered with the configured repository');

    const made = ([args, sql]) => /CREATE OR REPLACE VIEW/.test(sql) || args.includes('mk') || args.includes('update');
    const named = setup(['--views', 'cars_latest'], { RT_DEPLOYMENT: 'pilot' }, ['cars']);
    assert.equal(named.status, 2, named.stdout + named.stderr);
    assert.match(named.stdout, /REFUSE .*this deployment names itself \(RT_DEPLOYMENT=pilot\)[\s\S]*only the first deployment makes them/);
    assert.match(named.stdout, /run from the first deployment, whose rows they are \(its checkout, RT_DEPLOYMENT unset\)/, '#395 the refusal names the first deployment');
    assert.deepEqual([named.calls.filter(made), named.views], [[], []], 'no table or view went out');

    const tables = setup(['--tables'], { RT_DEPLOYMENT: 'pilot' });
    assert.equal(tables.status, 0, tables.stdout + tables.stderr);
    assert.ok(tables.calls.some(([args]) => args.includes('update') || args.includes('mk')), "its tables are anyone's");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
