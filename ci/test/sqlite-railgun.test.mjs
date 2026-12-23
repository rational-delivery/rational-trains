import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { config, timeZone } from '../../lib/config.mjs';
import { CAR_KEYS } from '../../lib/reviewers.mjs';
import { readCar, railgunSql } from '../../quality/car-summary.mjs';
import { CAR_STAGES_CASE, CAR_STAGES_COLUMNS, CAR_STAGES_ORDER, CAR_STAGES_WANT, carStagesRow, carStagesSql } from '../../quality/check-views/car-stages.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { FORMAT_CASE, FORMAT_LIST, PATH_CASES, RAILGUN_CASE, RAILGUN_COLUMNS, RAILGUN_WANT, railgunRow, WEEKS_CASE, WEEKS_COLUMNS, WEEKS_WANT } from '../../quality/railgun-check.mjs';
import { carQualitySql, carsSql, historySection, NOT_MEASURED, readRailgun, trainLine, trainReportSection, trainsSql } from '../../quality/railgun-report.mjs';
import { recordNotRead } from '../../quality/read-refusals.mjs';
import { updateHistory } from '../../quality/history.mjs';
import { pathClass, pathClassesOf, PATH_CLASSES, releaseNames as railgunNames } from '../../quality/railgun.mjs';
import { expandTwin, loadTwins, readTwin, releaseNames, shortHash, TWINS_DIR, VIEWS_DIR } from '../../quality/sqlite-views.mjs';
import { speedLine } from '../../quality/summary.mjs';
import { releaseThrough, unsetRelease } from '../../cloud-reviewer/test/release-facts.mjs';

const T = (hm) => `2026-10-20T${hm}:00Z`;
const REPO = config().repo;
const TWIN_FORMAT_LIST = /sha IN \(([^)]*)\)/;
const shas = (list) => [...list.matchAll(/'([^']*)'/g)].map((m) => m[1]);
const twinText = fs.readFileSync(path.join(TWINS_DIR, 'railgun_lines.sql'), 'utf8');

const railgunTwins = ({ files = unsetRelease(), format = FORMAT_CASE } = {}) =>
  loadTwins().map((t) =>
    t.name === 'v_railgun_weeks'
      ? readTwin(t.name, expandTwin(t.sql, { time_zone: () => timeZone() }), t.file)
      : t.name !== 'railgun_lines'
        ? t
        : readTwin(t.name, expandTwin(t.sql, { release_files: () => releaseNames(files) }).replace(TWIN_FORMAT_LIST, `sha IN (${format.map((s) => `'${s}'`).join(', ')})`), t.file),
  );

const stamped = (list) => list.map((r) => ({ recorded_at: T('08:00'), source: 'fixture', ...r }));
const caseRows = (c = RAILGUN_CASE) => ({ rows: { car_events: stamped(c.events), car_diffs: stamped(c.diffs), car_commits: stamped(c.commits), turn_usage: stamped(c.turns) }, asRows: { cars_latest: c.cars.map((r) => ({ ...r, repo: REPO })) } });
const reader = (db) => async (sql) => db.query(sql);

// protects: the twin's classifier drifting from railgun.mjs's PATH_CLASSES, for the first product's release files or a product's own
test("railgun_lines' twin classifies PATH_CASES as railgun.mjs does, pattern for pattern and in its order, for the first product's release files and another product's", () => {
  const classes = [...expandTwin(twinText, { release_files: () => releaseNames(unsetRelease()) }).matchAll(/WHEN regexp_contains\(path, '([^']+)'\) THEN '(\w+)'/g)].map((m) => [m[2], m[1]]);
  assert.deepEqual(classes.map(([name]) => name), PATH_CLASSES.map(([name]) => name));
  assert.deepEqual(classes.map(([, source]) => source), PATH_CLASSES.map(([, re]) => re.source.replaceAll('\\/', '/')));
  assert.match(twinText, /ELSE 'code'\s+END AS class/);

  const theirs = releaseThrough();
  const theirPaths = [['HISTORY.md', 'release'], ['meta/REL', 'release'], ['site/notes.json', 'release'], ['CHANGELOG.md', 'docs'], ['VERSION', 'code'], ['changelog.d/7.md', 'release'], ['pnpm-lock.yaml', 'release']];
  for (const [files, cases] of [[unsetRelease(), PATH_CASES], [theirs, theirPaths]]) {
    const db = fixtureJournal({ rows: { car_diffs: stamped(cases.map(([p], i) => ({ pr: i + 1, head: 'h', path: p, status: 'modified', additions: 1, deletions: 0 }))) }, twins: railgunTwins({ files }) });
    const got = db.query("SELECT path, class FROM railgun_lines WHERE kind = 'diff' ORDER BY pr").map((r) => [r.path, r.class]);
    assert.deepEqual(got, cases.map(([p, c]) => [p, c]));
    assert.deepEqual(cases.filter(([p, c]) => pathClass(p, pathClassesOf(railgunNames(files))) !== c), [], 'railgun.mjs agrees');
    db.close();
  }
});

// protects: a reformat commit counted as the car's lines, or the twin's list drifting from the BigQuery file's
test("railgun_lines' twin holds the BigQuery file's format commits sha for sha, and FORMAT_CASE's commits read as format commits", () => {
  const bigQuery = fs.readFileSync(path.join(VIEWS_DIR, 'railgun_lines.sql'), 'utf8');
  assert.deepEqual(shas(twinText.match(TWIN_FORMAT_LIST)[1]), shas(bigQuery.match(FORMAT_LIST)[0]));
  const db = fixtureJournal({ ...caseRows(), twins: railgunTwins() });
  const marked = db.query("SELECT DISTINCT sha FROM railgun_lines WHERE kind = 'commit' AND format_commit ORDER BY sha").map((r) => r.sha);
  assert.deepEqual(marked, [...FORMAT_CASE].sort());
  assert.deepEqual(db.query("SELECT DISTINCT format_commit FROM railgun_lines WHERE kind = 'diff'"), [{ format_commit: 'false' }]);
  db.close();
});

// protects: v_railgun's twin answering other figures than the BigQuery view's hand-worked case
test('v_railgun on SQLite gives RAILGUN_WANT for RAILGUN_CASE', () => {
  const db = fixtureJournal({ ...caseRows(), twins: railgunTwins() });
  const got = db.query(`SELECT ${RAILGUN_COLUMNS.join(', ')}, prs FROM v_railgun ORDER BY first_pr`);
  assert.deepEqual(got.map((r) => railgunRow(r, RAILGUN_COLUMNS)), RAILGUN_WANT);
  assert.deepEqual(got.find((r) => r.first_pr === '9602').prs, [{ v: '9602' }, { v: '9603' }]);
  db.close();
});

const vCars = [{ repo: REPO, pr: 9601, car_issue: 9501, branch: 'feat/9501-car', rounds: 1, ...Object.fromEntries(CAR_KEYS.flatMap((k) => [[`${k}_real`, k === 'sonnet' ? 2 : null], [`${k}_false`, k === 'sonnet' ? 1 : null]])), real_critical: 1, test_runs: 2, test_runs_passed: 2, api_price_usd: 4.5, to_pay_usd: 0, to_pay_unknown: 0 }];
const trainRows = {
  v_railgun_trains: [{ repo: REPO, train_issue: 9050, cars: 3, cars_with_go: 2, cars_with_lines: 2, hours: 2, lines: 500, speed: 250, peak_cars: 2, format_cars: 0, format_add: 0, first_go_at: T('10:00'), last_merged_at: T('12:00') }],
  v_trains: [{ repo: REPO, train_issue: 9050, version: '0.5.99', release_version: null, started_at: T('09:00'), state: 'running', rounds: 2, findings_real: 2, findings_false: 1, real_critical: 1, test_runs: 2, test_runs_passed: 2, api_price_usd: 4.5, api_price_unknown: 0, to_pay_usd: 0, to_pay_unknown: 0 }],
};

// protects: [2111-852e31] the car summary's Railgun line and the train report's speed failing, or reading other figures, on a SQLite journal
test("readCar's Railgun line and readRailgun's rows read the fixture's figures on SQLite, with no v_train_scorecard", async () => {
  const c = caseRows();
  const db = fixtureJournal({ rows: c.rows, asRows: { ...c.asRows, v_cars: vCars, ...trainRows }, twins: railgunTwins() });
  const queryImpl = reader(db);

  const car = await readCar(9601, { token: 't', queryImpl });
  assert.deepEqual(railgunRow(car.railgun, RAILGUN_COLUMNS), RAILGUN_WANT[0]);
  assert.ok(!('prs' in car.railgun));
  assert.match(speedLine(car.railgun), /net 300 \(300 lines of code, GO → ready 1 h 00 min\) · gross 200 \(400 of code and tests, GO → merged 2 h 00 min\)/);
  const loose = await readCar(9605, { token: 't', queryImpl });
  assert.deepEqual(railgunRow(loose.railgun, RAILGUN_COLUMNS), RAILGUN_WANT[3]);

  const { cars, trains } = await readRailgun({ train: 9050, token: 't', queryImpl });
  assert.deepEqual(cars.map((r) => [r.first_pr, r.rg_net, r.findings_real, r.findings_false, r.api_price_usd]), [['9608', null, null, null, null], ['9601', '300', '2', '1', '4.5'], ['9602', '60', null, null, null]]);
  assert.equal(cars[1].go_at, '2026-10-20T10:00:00.000Z');
  assert.ok(cars.every((r) => !('prs' in r)));
  assert.deepEqual([trains[0].train_issue, trains[0].speed, trains[0].first_go_at, trains[0].manual_releases_after, trains[0].known_issues_left], ['9050', '250', '2026-10-20T10:00:00.000Z', null, null]);
  assert.match(trainLine(trains[0]), new RegExp(`manual releases after it ${NOT_MEASURED}, known issues left ${NOT_MEASURED}`));
  db.close();
});

// protects: [2111-5b875b] a BigQuery read changed by its SQLite twin, or carsSql's SQLite form reading a CTE again
test("on BigQuery the car summary's and the report's reads are today's texts, character for character", () => {
  assert.equal(railgunSql('car_issue = 1084').bigquery, "SELECT * EXCEPT (prs) FROM`{{project}}.{{dataset}}.v_railgun` WHERE car_issue = 1084 AND repo = '{{repo}}'");
  assert.equal(railgunSql('first_pr = 5 AND car_issue IS NULL').sqlite, "SELECT * FROM`{{project}}.{{dataset}}.v_railgun` WHERE first_pr = 5 AND car_issue IS NULL AND repo = '{{repo}}'");
  const hashes = { cars: shortHash(carsSql().bigquery), carsTrain: shortHash(carsSql({ train: 9050 }).bigquery), trains: shortHash(trainsSql().bigquery), trainsTrain: shortHash(trainsSql({ train: 9050 }).bigquery) };
  assert.deepEqual(hashes, { cars: '1d424b9cde8e', carsTrain: 'ccdee0d5e4e7', trains: '2c0377bd3f30', trainsTrain: 'c117c17cc152' });
  assert.ok(!trainsSql().sqlite.includes('v_train_scorecard'));
  assert.ok(!/EXCEPT/.test(carsSql().sqlite));
  for (const text of [carsSql().sqlite, carsSql({ train: 9050 }).sqlite, carQualitySql().sqlite]) assert.doesNotMatch(text, /\bWITH\b/);
  assert.match(carQualitySql().sqlite, /FROM `\{\{project\}\}\.\{\{dataset\}\}\.v_cars`/);
});

// protects: v_railgun_weeks' twin answering other weeks than the BigQuery view's case, which check-views.mjs holds it to (#1111)
test('v_railgun_weeks on SQLite gives WEEKS_WANT for WEEKS_CASE', () => {
  const db = fixtureJournal({ rows: { main_commits: stamped(WEEKS_CASE) }, twins: railgunTwins() });
  assert.deepEqual(db.query(`SELECT ${WEEKS_COLUMNS.join(', ')} FROM v_railgun_weeks ORDER BY week`).map((r) => railgunRow(r, WEEKS_COLUMNS)), WEEKS_WANT);
  db.close();
});

// protects: v_car_stages' twin answering other stages than the BigQuery view's case, which check-views.mjs holds it to (#1111)
test('v_car_stages on SQLite, the twin readyJournal installs, gives CAR_STAGES_WANT for CAR_STAGES_CASE', () => {
  const db = fixtureJournal({ rows: CAR_STAGES_CASE });
  assert.deepEqual(db.query(`SELECT ${CAR_STAGES_COLUMNS.join(', ')} FROM v_car_stages ORDER BY ${CAR_STAGES_ORDER}`).map(carStagesRow), CAR_STAGES_WANT);
  db.close();
  const views = Object.fromEntries(fs.readdirSync(VIEWS_DIR).filter((f) => f.endsWith('.sql')).map((f) => [f.slice(0, -4), fs.readFileSync(path.join(VIEWS_DIR, f), 'utf8')]));
  const bigQuery = carStagesSql(views);
  assert.ok(!bigQuery.includes('{{project}}.{{dataset}}'), 'the BigQuery fixture reads a production table');
  for (const table of ['cars', 'car_events', 'test_runs']) assert.match(bigQuery, new RegExp(`fx_${table} AS \\(`));
});

const DEEP = "query: the pair's sqlite text: SQLite cannot read it (VIEWs and/or subqueries nested too deep) (SELECT r.*, 1 AS quality_apart FROM";
const sqliteNow = () => String(new (process.getBuiltinModule('node:sqlite').DatabaseSync)(':memory:').prepare('SELECT sqlite_version() AS v').get().v);

// protects: a read this host's SQLite refuses reading as "the journal could not be read", or as nothing at all (#2111)
test('[2111-a6fd23] a refused speed read is one "not read on this host\'s SQLite" line in the train report and in the history', async () => {
  const line = `not read on this host's SQLite ${sqliteNow()} (VIEWs and/or subqueries nested too deep): the deployment check names the read`;
  assert.equal(trainReportSection(new Error(DEEP)), `### Speed, quality and cost\n\n**Not shown:** the speed figures were ${line}.`);
  assert.match(trainReportSection(new Error('fetch failed')), /\*\*Not shown: the journal could not be read\*\* \(fetch failed\)/);
  assert.equal(historySection(null, { why: line }), `## Speed, quality and cost, by train\n\n_The speed figures were ${line}._`);
  const queryImpl = async (sql) => {
    if (String(sql?.sqlite ?? sql).includes('v_railgun` AS r')) throw new Error(DEEP);
    return [];
  };
  const errs = [];
  const write = process.stderr.write;
  process.stderr.write = (s) => (errs.push(String(s)), true);
  try {
    const r = await updateHistory({ token: 't', queryImpl, on: () => true });
    assert.ok(r.body.includes(`_The speed figures were ${line}._`), r.body);
  } finally {
    process.stderr.write = write;
  }
  assert.ok(errs.join('').includes(`== quality history: the speed figures were ${line}; the rest goes out`), errs.join(''));
});

// protects: a refusal written as a train's event with a made-up train, or a part over budget written at every refresh (#2111, #2112)
test('[2111-b2dd2b] a part not read is one read_refusals row a day, a train_events row read_refused only with the train its caller read for', async () => {
  const written = [];
  let seen = [];
  const asked = [];
  const o = { now: () => new Date('2026-12-07T10:00:00Z'), recordImpl: async (tables) => (written.push(tables), { ok: true }), queryImpl: async (sql, opts) => (asked.push(opts), seen) };
  await recordNotRead({ source: 'history.mjs', part: 'the scorecard', error: new Error('over its 512 MB budget, stopped'), ...o });
  assert.equal(written.length, 1);
  assert.deepEqual(Object.keys(written[0]), ['read_refusals']);
  const [row] = written[0].read_refusals;
  assert.deepEqual([row.refusal_id, row.source, row.part, row.reason, row.detail, row.train_issue], [`${config().deployment ?? 'first'}:history.mjs:the scorecard:2026-12-07`, 'history.mjs', 'the scorecard', 'over_budget', 'over its 512 MB budget', null]);
  assert.deepEqual([asked[0].params, asked[0].from], [{ id: row.refusal_id }, 'write']);
  seen = [{ refusal_id: row.refusal_id }];
  assert.deepEqual(await recordNotRead({ source: 'history.mjs', part: 'the scorecard', error: new Error('over its 512 MB budget, stopped'), ...o }), { ok: true, skipped: 'recorded today' });
  assert.equal(written.length, 1, 'the same part, the same day: no second row');
  seen = [];
  await recordNotRead({ source: 'car-report.mjs', part: 'the speed figures', error: new Error(DEEP), train: 9050, ...o });
  const both = written[1];
  assert.deepEqual([both.read_refusals[0].reason, both.read_refusals[0].train_issue, both.read_refusals[0].detail], ['refused', 9050, 'VIEWs and/or subqueries nested too deep']);
  assert.deepEqual([both.train_events[0].train_issue, both.train_events[0].stage, both.train_events[0].source], [9050, 'read_refused', 'car-report.mjs']);
  assert.deepEqual(await recordNotRead({ source: 'history.mjs', part: 'the lanes', error: new Error('fetch failed'), ...o }), { ok: true, skipped: 'neither refused nor over budget' });
  assert.equal(written.length, 2);
});
