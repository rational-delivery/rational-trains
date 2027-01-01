import { NAMES_ENV } from '../../lib/test-names.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { loadConfig, renderTemplate } from '../../lib/config.mjs';
import { renderBuild } from '../../ci/cloud-checkout.mjs';
import { withHostUrls } from '../../quality/host-url-projections.mjs';
import { ofRepo, repoStamp } from '../../quality/journal.mjs';
import { checkJournal, gateSql, inboxNamesSql, prRowsSql, TABLES } from '../../quality/journal-check.mjs';
import { readCar } from '../../quality/car-summary.mjs';
import { carRideEvents, readTrain } from '../../quality/train-status.mjs';
import { readHistory, readScorecard } from '../../quality/history.mjs';
import { trainStart, trainVersions } from '../../quality/project-fields.mjs';
import { carsSql, readRailgun, trainsSql } from '../../quality/railgun-report.mjs';
import { backfill } from '../../quality/backfill-human.mjs';
import { previousSql, readPrevious } from '../../train/gate-row.mjs';
import { readJournal } from '../../train/render.mjs';
import { BUILD_CONFIGS } from '../../train/deployment.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';

const root = productRoot();
const RT = systemRoot();
const read = (rel) => fs.readFileSync(path.join(RT, rel), 'utf8');

const FIRST = loadConfig({ env: { ...NAMES_ENV }, root: null });
const NAMED = loadConfig({ env: { ...NAMES_ENV, RT_DEPLOYMENT: 'pilot', RT_REPO_NAME: 'pilot-repo' }, root: null });
const OTHER = 'example-owner/other-repo';

test('the three builds and their launchers hand the run RT_DEPLOYMENT, empty for the first deployment', () => {
  for (const file of BUILD_CONFIGS) {
    const text = read(`ci/${file}`);
    const steps = text.split(/\n {2}- id: /).slice(1);
    assert.ok(steps.length >= 1, file);
    for (const step of steps) assert.match(step, /\n {6}- 'RT_DEPLOYMENT=\$\{_DEPLOYMENT\}'\n/, `${file}: step ${step.split('\n')[0]}`);
    assert.match(text, /\nsubstitutions:\n[\s\S]*\n {2}_DEPLOYMENT: ''\n/, `${file}: the first deployment's default`);
  }
  // #2222: cloud-test.sh submits through the Cloud Build adapter, which puts the ^~^ and _RUNNER in front.
  for (const [launcher, config, submit] of [['cloud-test.sh', 'cloudbuild-tests.yaml', 'select.mjs --launch cloud-build'], ['cloud-sweep.sh', 'cloudbuild-sweep.yaml', 'gcloud beta builds submit'], ['cloud-e2e.sh', 'cloudbuild-e2e.yaml', 'gcloud beta builds submit']]) {
    const text = read(`ci/${launcher}`);
    assert.match(text, /\ndeployment=\$\(node (?:rational-trains|\$rt)\/lib\/files\.mjs --deployment\) \|\| \{[^\n]*exit 1; \}\n/, `${launcher} reads the name, and stops on one it cannot read`);
    assert.ok(text.includes(`rational-trains/ci/${config}`) || text.includes(`$rt/ci/${config}`), launcher);
    assert.match(text, /--substitutions "(?:\^~\^)?[^"\n]*~_DEPLOYMENT=\$deployment"/, `${launcher} hands it in`);
    assert.ok(text.indexOf('files.mjs --deployment') < text.indexOf(submit), `${launcher}: read before the build is submitted`);
  }
  const coverage = read('ci/coverage-daily-build.json');
  JSON.parse(coverage);
  assert.match(renderBuild(coverage, FIRST), / -e RT_DEPLOYMENT= -e RUN_DEPLOYMENT= /, 'the first deployment: empty, which is unset');
  assert.match(renderBuild(coverage, NAMED), / -e RT_DEPLOYMENT=pilot -e RUN_DEPLOYMENT=pilot /);
  const step = (value) => loadConfig({ env: { ...NAMES_ENV, RT_DEPLOYMENT: value, RT_REPO_NAME: 'pilot-repo' }, root: null });
  assert.deepEqual([step('').deployment, repoStamp(step(''))], [null, 'example-owner/pilot-repo'], 'empty is unset: the first deployment, which stamps its own repository (#941)');
  assert.equal(repoStamp(step('pilot')), 'example-owner/pilot-repo');
});

test("the lanes' tests never read the build's RT_DEPLOYMENT", () => {
  const r = spawnSync(process.execPath, ['--import', path.join(RT, 'lib/test-names.mjs'), '-e', "process.stdout.write(process.env.RT_DEPLOYMENT ?? 'unset')"], { env: { ...process.env, RT_DEPLOYMENT: 'pilot' }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'unset');
});

test("ofRepo: a view's condition and a raw table's, per deployment", () => {
  assert.equal(ofRepo(), "repo = '{{repo}}'");
  assert.equal(ofRepo('c'), "c.repo = '{{repo}}'");
  assert.equal(ofRepo(null, { raw: true }), "(repo = '{{repo}}' OR (repo IS NULL AND '{{deployment}}' = ''))");
  assert.throws(() => ofRepo("x' OR 1=1 --"), /not a table alias/);
  assert.equal(renderTemplate(ofRepo(), FIRST), `repo = '${FIRST.repo}'`);
  assert.equal(renderTemplate(ofRepo(null, { raw: true }), FIRST), `(repo = '${FIRST.repo}' OR (repo IS NULL AND '' = ''))`);
  assert.equal(renderTemplate(ofRepo(null, { raw: true }), NAMED), "(repo = 'example-owner/pilot-repo' OR (repo IS NULL AND 'pilot' = ''))");
});

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const REF = /`\{\{project\}\}\.\{\{dataset\}\}\.([a-z0-9_]+)`(?:\s+AS\s+([a-z_]+))?/g;
const SHARED = new Set(['v_gemini_reconcile', 'reviewer_discounts', 'usage_reads_latest']);

function keeper(text, alias, cfg) {
  const a = alias ? `${alias}\\.` : '(?<![\\w.])';
  const mine = escape(cfg.repo);
  const named = escape(cfg.deployment ?? '');
  if (new RegExp(`\\(${a}repo = '${mine}' OR \\(${alias ? `${alias}\\.` : ''}repo IS NULL AND '${named}' = ''\\)\\)`).test(text)) return (r) => r.repo === cfg.repo || (r.repo == null && !cfg.deployment);
  if (new RegExp(`${a}repo = '${mine}'`).test(text)) return (r) => r.repo === cfg.repo;
  return () => true;
}

function warehouse(cfg, tables, { filter = true } = {}) {
  const sent = [];
  const queryImpl = async (q) => {
    const sql = q.bigquery ?? q;
    sent.push(sql, ...(q.sqlite ? [q.sqlite] : []));
    const text = renderTemplate(sql, cfg, { fact: () => null });
    const [first] = [...sql.matchAll(REF)];
    const rows = (first && tables[first[1]]) || [];
    return filter ? rows.filter(keeper(text, first?.[2] ?? null, cfg)) : rows;
  };
  return { queryImpl, sent };
}

const READERS = {
  'car-summary.mjs readCar': {
    tables: ({ view, tag }) => ({
      cars_latest: [{ repo: view, pr: '5', car_issue: tag === 'own' ? '10' : '99', train_issue: '7', branch: 'feat/10-a', opened_at: '1', merged_at: null }],
      review_runs_latest: [{ repo: view, pr: '5', round: '1', head: tag, reviewer: 'sonnet' }],
      findings_latest: [{ repo: view, pr: '5', round: '1', finding_id: tag }],
      test_runs_cars: [{ repo: view, run_id: tag, started_at: '1' }],
      car_events_latest: [{ repo: view, event_id: tag, stage: 'status_ready', ts: '1', detail: '#10', pr: '5' }],
      test_runs_latest: [{ repo: view, run_id: `run-${tag}`, pr: '5', started_at: '1', verdict: 'PASSED' }],
      car_costs_latest: [{ repo: view, pr: tag === 'own' ? '5' : '6', car_issue: '10', recorded_at: '1', api_price_usd: tag === 'own' ? '1' : '100' }],
      v_railgun: [{ repo: view, car_issue: '10', rg_net: tag }],
    }),
    run: async (queryImpl) => {
      const d = await readCar(5, { token: 't', queryImpl });
      return { car: d.car.car_issue, reviews: d.reviews.map((r) => r.head), findings: d.findings.map((f) => f.finding_id), tests: d.tests.map((t) => t.run_id), events: d.events.map((e) => e.event_id).sort(), costs: d.costs, railgun: d.railgun?.rg_net ?? null };
    },
  },
  'train-status.mjs readTrain': {
    tables: ({ view, tag }) => ({
      cars_latest: [{ repo: view, pr: tag === 'own' ? '5' : '6', car_issue: '10', opened_at: tag === 'own' ? '1' : '2', branch: 'feat/10-a' }],
      review_runs_latest: [{ repo: view, pr: '5', reviewer: tag }],
      car_events_latest: [{ repo: view, event_id: tag, pr: '5', ts: '1' }],
      test_runs_latest: [{ repo: view, run_id: tag, pr: '5', started_at: '1' }],
    }),
    run: async (queryImpl) => {
      const d = await readTrain([{ number: 10 }], { token: 't', queryImpl });
      return { pr: d.prOf.get(10)?.pr ?? null, reviews: d.reviews.map((r) => r.reviewer), events: d.events.map((e) => e.event_id), tests: d.tests.map((t) => t.run_id) };
    },
  },
  'train-status.mjs carRideEvents': {
    tables: ({ view, tag }) => ({
      car_events_latest: [{ repo: view, event_id: tag, stage: 'review', pr: '5', ts: '1' }],
      test_runs_latest: [{ repo: view, run_id: `run-${tag}`, pr: '5', started_at: '1', wall_seconds: '60', verdict: 'PASSED' }],
    }),
    run: async (queryImpl) => (await carRideEvents(5, { branch: 'feat/10-a', token: 't', queryImpl, strict: true })).map((e) => e.event_id).sort(),
  },
  'history.mjs readScorecard': {
    tables: ({ view, tag }) => ({ v_train_scorecard: [{ repo: view, train_issue: '7', started_at: '1', coverage_lines_pct: tag }] }),
    run: async (queryImpl) => (await readScorecard({ token: 't', queryImpl })).map((r) => r.coverage_lines_pct),
  },
  'history.mjs readHistory': {
    tables: ({ view, tag }) => ({
      v_train_scorecard: [{ repo: view, train_issue: '7', started_at: '1', coverage_lines_pct: tag }],
      v_trains: [{ repo: view, train_issue: '7', started_at: '1', short_name: tag }],
      v_reviewer_stats: [{ repo: view, reviewer: tag }],
      v_tests_trend: [{ repo: view, day: tag }],
      v_coverage_trend: [{ repo: view, day: tag }],
      v_flaky_files: [{ repo: view, path: tag, last_seen: '1' }],
      v_slowest_files: [{ repo: view, path: tag }],
      v_cars: [{ repo: view, car_issue: '10', go_at: '1', tag }],
      v_railgun_trains: [{ repo: view, train_issue: '7', first_go_at: '1', tag }],
      ...(tag === 'own' ? { v_costs: [{ repo: null, source: 'billing_export', day: '2026-10-25', cost_usd: '3' }], v_gemini_reconcile: [{ day: '2026-10-25', runs: '2' }] } : {}),
    }),
    run: async (queryImpl) => {
      const h = await readHistory({ token: 't', queryImpl });
      return { trains: h.trains.map((t) => t.short_name), reviewers: h.reviewers.map((r) => r.reviewer), tests: h.testsByDay.map((r) => r.day), coverage: h.coverage.map((r) => r.day), flaky: h.flaky.map((r) => r.path), slowest: h.slowest.map((r) => r.path), costs: h.costs, gemini: h.gemini, scorecard: h.scorecard?.map((r) => r.coverage_lines_pct), railgun: [h.railgun?.cars.map((c) => c.tag), h.railgun?.trains.map((t) => t.tag)] };
    },
  },
  'project-fields.mjs trainVersions, trainStart': {
    tables: ({ view, tag }) => ({ cars_latest: [{ repo: view, version: tag, started: tag }] }),
    run: async (queryImpl) => ({ versions: await trainVersions(7, { token: 't', queryImpl }), start: await trainStart(7, { token: 't', queryImpl }) }),
  },
  'railgun-report.mjs readRailgun': {
    tables: ({ view, tag }) => ({ v_cars: [{ repo: view, car_issue: '10', go_at: '1', tag }], v_railgun_trains: [{ repo: view, train_issue: '7', first_go_at: '1', tag }] }),
    run: async (queryImpl) => {
      const r = await readRailgun({ token: 't', queryImpl });
      return { cars: r.cars.map((c) => c.tag), trains: r.trains.map((t) => t.tag) };
    },
  },
  'render.mjs readJournal': {
    tables: ({ view, tag }) => ({
      trains_latest: [{ repo: view, train_issue: '7', state: 'running', short_name: tag }],
      manual_steps_latest: [{ repo: view, step_id: `7:${tag}`, train_issue: '7', status: 'open' }],
    }),
    run: async (queryImpl) => {
      const j = await readJournal([7], { token: 't', queryImpl });
      return { train: j.trains.get(7)?.shortName ?? null, steps: (j.steps.get(7) ?? []).map((s) => s.stepId) };
    },
  },
  'gate-row.mjs readPrevious (the raw gate_runs)': {
    tables: ({ raw, tag }) => ({ gate_runs: [{ repo: raw, verdict: 'GO', reason: tag, recorded_at: '1' }] }),
    run: async (queryImpl) => {
      const r = await readPrevious(7, { env: {}, read: queryImpl });
      return r.ok ? r.row?.reason ?? null : r.error;
    },
  },
  'backfill-human.mjs backfill (dry run)': {
    tables: ({ view, tag }) => ({
      car_costs_latest: [{ repo: view, pr: tag === 'own' ? '6' : '5', car_issue: tag === 'own' ? '10' : '99', recorded_at: '1', human_hours: '2', source: 'project-fields' }],
      cars_latest: [{ repo: view, pr: tag === 'own' ? '6' : '5', car_issue: tag === 'own' ? '10' : '99', branch: 'feat/10-a', merge_commit: null, merged_at: null }],
    }),
    run: async (queryImpl) => {
      const gh = (args) => (args[0] === 'pr' ? JSON.stringify({ files: [], headRefName: 'feat/10-a', mergeCommit: null }) : '');
      const r = await backfill({ prs: [], post: false, gh, queryImpl, token: 't', settleMs: 0, log: () => {} });
      return (r.all ?? []).map((c) => [c.pr, c.car_issue]);
    },
  },
};

function journalOf(cfg, tables) {
  const own = tables({ view: cfg.repo, raw: cfg.deployment ? cfg.repo : null, tag: 'own' });
  const others = [tables({ view: OTHER, raw: OTHER, tag: 'other' })];
  if (cfg.deployment) others.push(tables({ view: FIRST.repo, raw: null, tag: 'first' }));
  const all = {};
  for (const set of [...others, own]) for (const [name, rows] of Object.entries(set)) all[name] = [...(all[name] ?? []), ...rows];
  return { own, all };
}

// protects: every reader returns only its own deployment's rows from the one journal
for (const [name, reader] of Object.entries(READERS)) {
  test(`${name}: its own deployment's rows alone, the first deployment's as before`, async () => {
    for (const cfg of [FIRST, NAMED]) {
      const who = cfg.deployment ?? 'the first deployment';
      const { own, all } = journalOf(cfg, reader.tables);
      const before = await reader.run(warehouse(cfg, own, { filter: false }).queryImpl);
      const mixed = await reader.run(warehouse(cfg, all, { filter: false }).queryImpl);
      assert.notDeepEqual(mixed, before, `${who}: the fixture bites (another repository's rows change an unfiltered read)`);
      const { queryImpl, sent } = warehouse(cfg, all);
      assert.deepEqual(await reader.run(queryImpl), before, `${who}: only its own rows`);
      assert.ok(sent.length > 0, 'the reader asked the journal');
    }
  });
}

function unscoped(sql) {
  const total = (table) => SHARED.has(table) || (table === 'v_costs' && sql.includes("source = 'billing_export'"));
  const refs = [...sql.matchAll(REF)].map((m) => ({ table: m[1], alias: m[2] ?? null })).filter((r) => !total(r.table));
  const missing = [];
  const bare = refs.filter((r) => !r.alias);
  for (const r of refs.filter((x) => x.alias)) {
    const need = TABLES.includes(r.table) ? `(${r.alias}.repo = '{{repo}}' OR (${r.alias}.repo IS NULL AND '{{deployment}}' = ''))` : `${r.alias}.repo = '{{repo}}'`;
    if (!sql.includes(need)) missing.push(`${r.table} AS ${r.alias}`);
  }
  const rawBare = bare.filter((r) => TABLES.includes(r.table)).length;
  const rawConditions = sql.split(`(repo = '{{repo}}' OR (repo IS NULL AND '{{deployment}}' = ''))`).length - 1;
  if (rawConditions < rawBare) missing.push(...bare.filter((r) => TABLES.includes(r.table)).map((r) => r.table));
  const viewConditions = [...sql.matchAll(/(?<![\w.(])repo = '\{\{repo\}\}'/g)].length;
  if (viewConditions < bare.length - rawBare) missing.push(...bare.filter((r) => !TABLES.includes(r.table)).map((r) => r.table));
  return missing;
}

test('every query the readers send carries its repository for every table it reads', async () => {
  const built = [prRowsSql([5, 6]), gateSql([7]), previousSql(7), carsSql(), carsSql({ train: 7 }), trainsSql(), trainsSql({ train: 7 })].flatMap((p) => [p.bigquery, p.sqlite]);
  const sent = [];
  for (const reader of Object.values(READERS)) {
    const w = warehouse(FIRST, journalOf(FIRST, reader.tables).all);
    await reader.run(w.queryImpl);
    sent.push(...w.sent);
  }
  const w = warehouse(FIRST, { trains_latest: [{ repo: FIRST.repo, train_issue: '7', state: 'running', first_recorded_at: '2026-10-25T00:00:00Z' }] });
  const gh = (args) => (args[0] === 'pr' ? [{ number: 5, headRefName: 'feat/10-a', title: 'x' }] : /sub_issues/.test(String(args[1])) ? [10] : { body: '**State:** running.' });
  await checkJournal({ trains: [7], token: 't', queryImpl: w.queryImpl, gh, deployment: null });
  const names = inboxNamesSql();
  sent.push(...w.sent.filter((s) => !/INFORMATION_SCHEMA|pragma_table_info|GROUP BY repo$/.test(s) && !/AS table_name, repo AS repo/.test(s) && s !== names.bigquery && s !== names.sqlite));
  assert.ok(sent.length >= 40, `the readers' queries were captured: ${sent.length}`);
  const bad = [...built, ...sent].map((sql) => ({ sql, missing: unscoped(sql) })).filter((x) => x.missing.length);
  assert.deepEqual(bad.map((x) => `${x.missing.join(', ')} in: ${x.sql.slice(0, 160)}`), []);
});

const READER_FILES = {
  'quality/journal-check.mjs': 1,
  'quality/backfill-human.mjs': 0,
  'quality/car-summary.mjs': 0,
  'quality/project-fields.mjs': 0,
  'quality/train-status.mjs': 0,
  'quality/history.mjs': 2,
  'quality/railgun-report.mjs': 0,
  'train/gate-row.mjs': 0,
  'train/render.mjs': 0,
  'train/watch/train-railgun.mjs': 0,
  'quality/backfill-statuses.mjs': 0,
  'quality/reliability.mjs': 0,
  'quality/prod-verify.mjs': 0,
  'quality/effort-check.mjs': 0,
  'quality/coupling.mjs': 0,
  'quality/suite-time.mjs': 0,
};

test('each reader file: a repository condition for every table it reads', () => {
  for (const [file, shared] of Object.entries(READER_FILES)) {
    const text = read(file);
    const refs = [...text.matchAll(/(?:\{\{dataset\}\}|\$\{[QTV]\}|\bQ \+ ")\.([a-z0-9_]+)\\?`/g)].length;
    const conditions = [...text.matchAll(/\$\{MINE\}|ofRepo\(|(?<![\w.])(?:[a-z]+\.)?repo = '\{\{repo\}\}'/g)].length - (text.includes('const MINE = ofRepo()') ? 1 : 0);
    assert.ok(refs > 0, `${file}: its reads were found`);
    assert.equal(conditions, refs - shared, `${file}: ${refs} tables read (${shared} shared on purpose), ${conditions} repository conditions`);
  }
});

test("the weekly report's queries: this deployment's rows, the shared ones named", () => {
  const text = read('report/queries.sql');
  const queries = text.split(/\n(?=-- \d+\. )/).slice(1);
  assert.equal(queries.length, 31);
  assert.equal(queries.some((q) => q.startsWith('-- 11. ')), false, 'query 11, a product dataset, is retired (#493)');
  for (const q of queries) {
    const n = Number(q.match(/^-- (\d+)\./)[1]);
    const sql = q.split('\n').filter((l) => !l.startsWith('--')).join('\n');
    const refs = [...sql.matchAll(/`\{\{project\}\}\.\{\{dataset\}\}\.([a-z0-9_]+)`/g)].map((m) => m[1]);
    const conditions = [...sql.matchAll(/repo = '\{\{journal_repo\}\}'/g)].length;
    if (n === 10) assert.deepEqual([refs, conditions], [['usage_reads_latest'], 0], 'the one subscription: every deployment reads the same window');
    else assert.equal(conditions, refs.length, `query ${n}: ${refs.join(', ')}`);
  }
  assert.match(text, /FROM `\{\{project\}\}\.\{\{dataset\}\}\.v_costs` WHERE repo IS NULL OR repo = '\{\{journal_repo\}\}' GROUP BY/, "the bill's rows (NULL) stay in");
  const rendered = renderTemplate(text, FIRST, { fact: () => null });
  assert.ok(!rendered.includes('{{'));
  assert.ok(rendered.includes(`repo = '${FIRST.repo}'`));
  assert.equal(NAMED.journalRepo, 'example-owner/pilot-repo', '#674: no install id, the repository alone');
});

test("v_cars' links from the row's repository; the page lists #1658 as built", () => {
  const view = withHostUrls(read('quality/views/v_cars.sql'), 'bigquery');
  assert.ok(!view.includes('{{repo_url}}'), 'no link from the checkout');
  for (const link of ["CONCAT('https://github.com/', c.repo, '/issues/', CAST(c.car_issue AS STRING))", "CONCAT('https://github.com/', c.repo, '/issues/', CAST(c.train_issue AS STRING))", "CONCAT('https://github.com/', c.repo, '/commit/', c.merge_commit)"]) assert.ok(view.includes(link), link);
  assert.match(read('quality/views/cars_latest.sql'), /COALESCE\(repo, '\{\{repo\}\}'\) AS repo/, "cars_latest names the first deployment's rows");
  const page = fs.readFileSync(path.join(root, 'docs/designs/second-deployment.md'), 'utf8');
  const notBuilt = page.split(/\n## 6\. /)[1]?.split(/\n## /)[0] ?? '';
  assert.ok(!notBuilt.includes('#1658') && !notBuilt.includes('issues/1658'), 'section 6 no longer lists #1658');
  for (const file of BUILD_CONFIGS) assert.ok(read(`ci/${file}`).includes('RT_DEPLOYMENT'), `${file}: what deployment.mjs --check reads`);
});
