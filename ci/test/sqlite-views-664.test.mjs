import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { openDatabase } from '../../lib/sqlite.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { readScorecard } from '../../quality/history.mjs';
import { FORMAT_CASE, RAILGUN_CASE } from '../../quality/railgun-check.mjs';
import { readRailgun } from '../../quality/railgun-report.mjs';
import { readyJournal } from '../../quality/sqlite-journal.mjs';
import { ensureViews, expandTwin, loadTwins, readTwin, releaseNames, sqlTokens, viewStatements } from '../../quality/sqlite-views.mjs';
import { unsetRelease } from '../../cloud-reviewer/test/release-facts.mjs';

const T = (hm) => `2026-10-20T${hm}:00Z`;
const viewsOf = (db) => db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'view' ORDER BY name").all();

// protects: a view that reads a CTE, which SQLite 3.54 refuses once the statement has opened 1000 cursors
test("no view of the journal reads a CTE: each twin's CTEs are views of their own, <view>__<cte>", () => {
  const db = readyJournal(openDatabase(':memory:'));
  const withCte = viewsOf(db).filter((v) => sqlTokens(v.sql).some((t) => t.kw === 'WITH'));
  assert.deepEqual(withCte.map((v) => v.name), []);
  assert.ok(viewsOf(db).some((v) => v.name === 'v_train_scorecard__figures'));
  db.close();
});

const CTE_VIEW = `-- twin of nothing
CREATE VIEW v_x AS
WITH cars AS (
  SELECT pr, state, 'FROM cars' AS said FROM cars_latest WHERE state = 'MERGED' -- FROM cars
),
n AS MATERIALIZED (SELECT COUNT(*) AS cars FROM cars),
named (k) AS NOT MATERIALIZED (SELECT c.pr FROM cars c)
SELECT cars.pr, cars.said, n.cars, (SELECT COUNT(*) FROM named) AS k, x.k AS also
FROM cars JOIN n ON TRUE, named AS x
WHERE x.k = cars.pr`;

// protects: a hoisted CTE that reads another table, or a column named as a CTE renamed with it
test('viewStatements makes each CTE a view read under its old name, and the view gives the rows the CTE did', () => {
  const statements = viewStatements(CTE_VIEW);
  assert.deepEqual(statements.map((s) => s.name), ['v_x__cars', 'v_x__n', 'v_x__named', 'v_x']);
  assert.equal(statements[2].sql, 'CREATE VIEW v_x__named(k) AS\nSELECT c.pr FROM v_x__cars c');
  assert.match(statements[3].sql, /^CREATE VIEW v_x AS\nSELECT cars\.pr, .*FROM v_x__named AS named\) AS k, .*\nFROM v_x__cars AS cars JOIN v_x__n AS n ON TRUE, v_x__named AS x\n/s);
  const rows = (make) => {
    const db = readyJournal(openDatabase(':memory:'));
    for (const [pr, state] of [[1, 'MERGED'], [2, 'OPEN'], [3, 'MERGED']]) db.prepare("INSERT INTO cars (pr, recorded_at, source, state) VALUES (?, 1, 'fixture', ?)").run(pr, state);
    make(db);
    const got = db.prepare('SELECT * FROM v_x ORDER BY pr').all();
    db.close();
    return got;
  };
  const want = rows((db) => db.exec(CTE_VIEW));
  assert.equal(want.length, 2);
  assert.deepEqual(rows((db) => statements.forEach((s) => db.exec(s.sql))), want);
  assert.throws(() => viewStatements('CREATE VIEW v_r AS WITH RECURSIVE n AS (SELECT 1) SELECT * FROM n'), /recursive/);
});

// protects: a journal whose stored view differs from its twin read as in place because _meta.views holds its hash
test('ensureViews makes the views again when a stored definition, or a CTE view, differs from its twin under the same hash', () => {
  const db = readyJournal(openDatabase(':memory:'));
  const held = viewsOf(db);
  db.exec('DROP VIEW _scorecard_train_run; CREATE VIEW _scorecard_train_run AS SELECT * FROM test_runs');
  assert.equal(ensureViews(db).length, loadTwins().length);
  assert.deepEqual(viewsOf(db), held);
  db.exec('DROP VIEW v_trains__ev');
  assert.equal(ensureViews(db).length, loadTwins().length);
  assert.deepEqual(viewsOf(db), held);
  assert.deepEqual(ensureViews(db), []);
  db.close();
});

const stamped = (list) => list.map((r) => ({ recorded_at: T('08:00'), source: 'fixture', ...r }));
const run = (id, pr, branch, label, hm, typed) => ({ run_id: id, pr, branch, label, verdict: 'PASSED', started_at: T(hm), from_summary: true, type_checked_pct: typed });
const finding = (id, kind, rule, count, held = null) => ({ run_id: id, tool: 'eslint', kind, rule, status: 'ok', count, held });

function journal() {
  const formats = `sha IN (${FORMAT_CASE.map((s) => `'${s}'`).join(', ')})`;
  const twins = loadTwins().map((t) => (t.name !== 'railgun_lines' ? t : readTwin(t.name, expandTwin(t.sql, { release_files: () => releaseNames(unsetRelease()) }).replace(/sha IN \(([^)]*)\)/, formats), t.file)));
  const c = RAILGUN_CASE;
  return fixtureJournal({
    rows: {
      cars: stamped(c.cars.map((r) => ({ ...r, state: r.merged_at ? 'MERGED' : 'OPEN' }))),
      car_events: stamped(c.events),
      car_diffs: stamped(c.diffs),
      car_commits: stamped(c.commits),
      test_runs: stamped([run('rel', 9606, 'train/0.5.99', 'release', '12:15', 88), run('q11', 9611, 'feat/9511-car', 'release-queue', '14:05', 91)]),
      static_findings: stamped([finding('rel', 'tool', '(tool)', 7), finding('rel', 'rule', 'no-unused-vars', 7, true)]),
    },
    twins,
  });
}

// protects: [2111-fb8a3e] the Quality history's scorecard and speed reads, and the four views they stand on, refused by a newer SQLite
test("the four views, the scorecard's read and the train speed's give the expected rows from base tables, no view stubbed", async () => {
  const db = journal();
  const pick = (sql, columns) => db.query(sql).map((r) => columns.map((c) => r[c]));
  assert.deepEqual(pick('SELECT * FROM _scorecard_train_run ORDER BY train_issue', ['train_issue', 'run_id', 'run_of', 'type_checked_pct']), [
    ['9050', 'rel', 'release', '88'],
    ['9052', 'q11', 'queue', '91'],
  ]);
  assert.deepEqual(pick('SELECT * FROM _scorecard_static', ['train_issue', 'tools', 'eslint_ok', 'eslint_findings', 'eslint_rules_held']), [['9050', '1', 'true', '7', '1']]);
  const speed = ['train_issue', 'cars', 'cars_with_go', 'cars_with_lines', 'hours', 'lines', 'speed', 'peak_cars', 'format_cars', 'format_add'];
  const trains = [
    ['9050', '3', '2', '2', '2', '500', '250', '2', '0', '0'],
    ['9051', '1', '1', '0', '0.8333333333333334', null, null, '1', '0', null],
    ['9052', '2', '2', '2', '1.5', '405', '270', '2', '1', '860'],
  ];
  assert.deepEqual(pick('SELECT * FROM v_railgun_trains ORDER BY train_issue', speed), trains);
  const card = ['train_issue', 'cars', 'merged', 'released_once', 'type_checked_pct', 'eslint_findings', 'static_run_of', 'rounds_per_car'];
  const rows = (await readScorecard({ queryImpl: async (sql) => db.query(sql) })).map((r) => card.map((c) => r[c]));
  assert.deepEqual(rows, [
    ['9050', '4', '3', 'true', '88', '7', 'release', null],
    ['9051', '1', '1', 'true', null, null, null, null],
    ['9052', '2', '2', 'true', '91', null, null, null],
    ['9053', '1', '0', 'true', null, null, null, null],
  ]);
  assert.deepEqual(pick('SELECT * FROM v_train_scorecard ORDER BY train_issue', card), rows);
  const read = await readRailgun({ train: 9050, token: 't', queryImpl: async (sql) => db.query(sql) });
  assert.deepEqual(read.trains.map((t) => speed.map((c) => t[c])), [trains[0]]);
  assert.deepEqual(read.cars.map((r) => [r.first_pr, r.rg_gross]), [['9608', null], ['9601', '200'], ['9602', '100']]);
  db.close();
});
