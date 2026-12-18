// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

import { loadSqlite, openDatabase } from '../../lib/sqlite.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { benchRows, freshness, onOneStore, pullReady, pullSource, readStoreOf, RECHECK_MS, reloadMirror, repoStamp, staleMs, syncedAt, trainStateRow } from '../../quality/journal.mjs';
import { querySync } from '../../quality/journal-sync.mjs';
import { COUNTED_KEY, main, OVERLAP_MS, pull } from '../../quality/journal-pull.mjs';
import { RAILGUN_CASE } from '../../quality/railgun-check.mjs';
import { insertRows, readyJournal, setAsideCopy } from '../../quality/sqlite-journal.mjs';
import { journalFile, pulledTables } from '../../quality/sqlite-schema.mjs';
import { cloud } from './fixtures/bigquery-journal.mjs';

const ME = /** @type {string} */ (repoStamp());
const OTHER = 'example-owner/other-repo@1a2b3c4d';
const NOW = Date.parse('2026-11-20T12:00:00.000Z');
/** A 5-minute pull's limit, 15 minutes, which these cases were written at (#2261). */
const STALE_MS = staleMs({ get: () => '5' });
const at = (/** @type {number} */ minutes) => new Date(NOW + minutes * 60_000).toISOString();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1335-'));
let files = 0;

/** @param {Partial<{ file: string, repo: string | null, first: boolean, source: string }>} [o] */
const target = (o = {}) => ({ file: path.join(dir, `journal-${(files += 1)}.db`), repo: ME, first: true, source: pullSource(), ...o });

/** @param {ReturnType<typeof cloud>} bq @param {ReturnType<typeof target>[]} targets @param {number} minutes @param {Partial<Parameters<typeof pull>[1]>} [o] */
async function pullAt(bq, targets, minutes, o = {}) {
  const lines = [];
  const r = await pull(targets, { token: 't', fetchImpl: /** @type {typeof fetch} */ (/** @type {unknown} */ (bq.fetchImpl)), now: () => NOW + minutes * 60_000, log: (l) => lines.push(l), ...o });
  return { ...r, lines };
}

/** @param {string} file @param {string} sql @param {...(string | number | null)} args */
const local = (file, sql, ...args) => Number(Object.values(/** @type {object} */ (openDatabase(file).prepare(sql).get(...args)))[0]);

const mine = (/** @type {Record<string, unknown>} */ r, /** @type {number} */ i) => ({ ...r, repo: i % 2 ? null : ME });
const stamped = (/** @type {Record<string, unknown>[]} */ list) => list.map((r) => ({ recorded_at: at(-24 * 60), ...r }));
const caseRows = () => ({
  cars: stamped(RAILGUN_CASE.cars).map(mine),
  car_events: stamped(RAILGUN_CASE.events).map(mine),
  car_diffs: stamped(RAILGUN_CASE.diffs).map(mine),
  car_commits: stamped(RAILGUN_CASE.commits).map(mine),
  manual_steps: [9050, 9050, 9051].map((train, i) => mine({ event_id: `s${i}:open`, step_id: `s${i}`, train_issue: train, recorded_at: at(-60), status: 'open' }, i)),
});
const others = () => ({
  cars: stamped(RAILGUN_CASE.cars).map((r) => ({ ...r, repo: OTHER })),
  manual_steps: [{ event_id: 'o:open', step_id: 'o', train_issue: 9050, recorded_at: at(-60), status: 'open', repo: OTHER }],
});

const PER_TRAIN = {
  v_railgun_trains: 'SELECT train_issue, cars, cars_with_go, lines FROM v_railgun_trains WHERE repo = ? ORDER BY train_issue',
  cars_latest: 'SELECT train_issue, COUNT(*) AS n FROM cars_latest WHERE repo = ? GROUP BY train_issue ORDER BY train_issue',
  manual_steps_latest: 'SELECT train_issue, COUNT(*) AS n FROM manual_steps_latest WHERE repo = ? GROUP BY train_issue ORDER BY train_issue',
};

// protects: a copy that answers otherwise than BigQuery, takes another repository's rows, or reads local before every table landed
test('a bootstrap copies every pulled table of this repository and the rows with none, and the views answer per train as BigQuery does', async () => {
  const bq = cloud(caseRows());
  for (const [table, list] of Object.entries(others())) bq.add(table, list);
  const twice = { run_id: 'r1', source: 'build', recorded_at: at(-30), verdict: 'pass', from_summary: false, repo: ME };
  bq.add('test_runs', [twice, twice]);
  const me = target({ file: journalFile() });
  const r = await pullAt(bq, [me], 0);
  assert.deepEqual(r.failed, [], r.lines.join('\n'));
  assert.equal(pullReady({ source: () => me.source }), true);
  const db = openDatabase(me.file);
  for (const [view, sql] of Object.entries(PER_TRAIN)) {
    const want = bq.db.prepare(sql).all(ME);
    assert.ok(want.length >= 2, view);
    assert.deepEqual(db.prepare(sql).all(ME), want, view);
  }
  for (const table of pulledTables()) {
    const row = /** @type {any} */ (db.prepare('SELECT * FROM _synced WHERE tbl = ?').get(table));
    assert.deepEqual([row.source, row.bootstrapped_at != null, row.synced_at, row.rows], [me.source, true, at(0), local(me.file, `SELECT COUNT(*) FROM "${table}"`)], table);
    assert.equal(row.rows, bq.count(`SELECT COUNT(*) FROM "${table}" WHERE repo IS NULL OR repo = ?`, ME), table);
  }
  assert.equal(local(me.file, 'SELECT COUNT(*) FROM cars WHERE repo = ?', OTHER), 0);
  assert.equal(local(me.file, 'SELECT COUNT(*) FROM cars WHERE repo IS NULL'), bq.count('SELECT COUNT(*) FROM cars WHERE repo IS NULL'));
  assert.equal(local(me.file, 'SELECT COUNT(*) FROM test_runs'), 2, "a row BigQuery holds twice stays two: the copy skips _inserts' dedupe");
  assert.equal(local(me.file, 'SELECT COUNT(*) FROM _inserts'), 0);
  assert.ok(!bq.sent.some((sql) => /settings_snapshots|benchmark_runs/.test(sql)), 'NOT_PULLED stays in the write store');
});

// protects: a late row lost, a re-read row doubled, a backfilled day never repaired, a count run every 5 minutes
test('the overlap takes a late row once, the daily count reads a backfilled day again, and a repeated pull changes nothing', async () => {
  const bq = cloud({ trains: [{ event_id: 'a', train_issue: 1, recorded_at: at(-30), state: 'ready' }] });
  const me = target();
  await pullAt(bq, [me], 0);
  const watermark = String(local(me.file, "SELECT strftime('%s', watermark) FROM _synced WHERE tbl = 'trains'"));
  assert.equal(Number(watermark) * 1000, NOW - 30 * 60_000, 'the newest row, never past the pull');
  bq.add('trains', [{ event_id: 'late', train_issue: 1, recorded_at: at(-90), state: 'running' }, { event_id: 'backfilled', train_issue: 1, recorded_at: at(-10 * 24 * 60), state: 'draft' }]);
  bq.sent.length = 0;
  await pullAt(bq, [me], 5);
  await pullAt(bq, [me], 10);
  const once = (/** @type {string} */ id) => local(me.file, 'SELECT COUNT(*) FROM trains WHERE event_id = ?', id);
  assert.deepEqual([once('a'), once('late'), once('backfilled')], [1, 1, 0], 'inside the overlap once; outside it not yet');
  assert.ok(bq.sent.some((sql) => sql.startsWith('SELECT *') && sql.includes('.trains`') && sql.includes('recorded_at >= TIMESTAMP(@from)')));
  assert.ok(!bq.sent.some((sql) => sql.includes('FORMAT_TIMESTAMP')), 'the count is daily, not every pull');
  const counted = await pullAt(bq, [me], 25 * 60, { tables: ['trains'] });
  assert.match(counted.lines[0], /^OK {4}table trains: 1 days whose count differed read again, /);
  assert.deepEqual([once('a'), once('late'), once('backfilled')], [1, 1, 1]);
  const again = await pullAt(bq, [me], 26 * 60, { tables: ['trains'], count: true });
  assert.match(again.lines[0], /: 0 days whose count differed read again, /);
  assert.equal(local(me.file, 'SELECT COUNT(*) FROM trains'), 3);
  assert.ok(openDatabase(me.file).prepare('SELECT value FROM _meta WHERE key = ?').get(COUNTED_KEY));
  assert.equal(OVERLAP_MS, 2 * 3600_000);
});

// protects: a recently recorded row with an old event time pruned away, or a local row the window deleted and never fetched again
test('a table partitioned on another column is pruned only below its window\'s oldest value: old event times, new and kept, stay', async () => {
  const run = (/** @type {string} */ id, /** @type {string} */ started, /** @type {number} */ minutes) => ({ run_id: id, path: 'a.test.mjs', status: 'pass', started_at: started, recorded_at: at(minutes) });
  const event = (/** @type {string} */ id, /** @type {number} */ minutes) => ({ event_id: id, stage: 'status_ready', ts: '2025-02-01T00:00:00Z', recorded_at: at(minutes) });
  const bq = cloud({ test_files: [run('kept', '2025-01-01T00:00:00Z', -30), run('null', null, -30)], car_events: [event('e1', -30)], gemini_runs: [{ execution: 'x', finished_at: '2025-03-01T00:00:00Z', recorded_at: at(-30) }] });
  const me = target();
  await pullAt(bq, [me], 0);
  bq.add('test_files', [run('new', '2024-06-01T00:00:00Z', -20)]);
  bq.add('car_events', [event('e2', -20)]);
  bq.sent.length = 0;
  await pullAt(bq, [me], 5, { tables: ['test_files', 'car_events', 'gemini_runs'] });
  assert.deepEqual(openDatabase(me.file).prepare('SELECT run_id FROM test_files ORDER BY run_id').all().map((r) => r.run_id), ['kept', 'new', 'null']);
  assert.equal(local(me.file, 'SELECT COUNT(*) FROM car_events'), 2);
  for (const [table, part] of [['test_files', 'started_at'], ['car_events', 'ts'], ['gemini_runs', 'finished_at']]) {
    assert.ok(bq.sent.some((sql) => sql.startsWith(`SELECT MIN(${part}) AS low`) && sql.includes(`.${table}\``)), table);
    assert.ok(bq.sent.some((sql) => sql.startsWith('SELECT *') && sql.includes(`.${table}\``) && sql.includes(`(${part} >= TIMESTAMP(@low) OR ${part} IS NULL)`)), table);
  }
});

// protects: one read per deployment where the dataset is shared, a named deployment given the rows with no repo
test("one read of BigQuery per table serves two deployments' copies, each its own rows, the rows with none only the first's", async () => {
  const bq = cloud({ trains: [{ event_id: 'm', train_issue: 1, recorded_at: at(-30), repo: ME }, { event_id: 'n', train_issue: 1, recorded_at: at(-30) }, { event_id: 'o', train_issue: 1, recorded_at: at(-30), repo: OTHER }] });
  const first = target();
  const named = target({ repo: OTHER, first: false, source: `example-project.example_dataset ${OTHER}` });
  const r = await pullAt(bq, [first, named], 0);
  assert.deepEqual(r.failed, []);
  const ids = (/** @type {string} */ file) => openDatabase(file).prepare('SELECT event_id FROM trains ORDER BY event_id').all().map((row) => row.event_id);
  assert.deepEqual([ids(first.file), ids(named.file)], [['m', 'n'], ['o']]);
  assert.equal(bq.sent.filter((sql) => sql.startsWith('SELECT *') && sql.includes('.trains`')).length, 1);
  assert.deepEqual([pullReady({ file: first.file, source: () => first.source }), pullReady({ file: named.file, source: () => named.source })], [true, true]);
});

// protects: a second deployment with the same repository stamp left an empty copy, marked bootstrapped and fresh (#1444 C2)
test('two deployments with one repository stamp each get every row of it, at the bootstrap and after; the rows with none only the first', async () => {
  const bq = cloud({ trains: [{ event_id: 'm', train_issue: 1, recorded_at: at(-30), repo: ME }, { event_id: 'n', train_issue: 1, recorded_at: at(-30) }] });
  const first = target();
  const twin = target({ first: false });
  assert.deepEqual((await pullAt(bq, [first, twin], 0, { tables: ['trains'] })).failed, []);
  bq.add('trains', [{ event_id: 'p', train_issue: 1, recorded_at: at(2), repo: ME }]);
  assert.deepEqual((await pullAt(bq, [first, twin], 5, { tables: ['trains'] })).failed, []);
  const ids = (/** @type {string} */ file) => openDatabase(file).prepare('SELECT event_id FROM trains ORDER BY event_id').all().map((row) => row.event_id);
  assert.deepEqual([ids(first.file), ids(twin.file)], [['m', 'n', 'p'], ['m', 'p']]);
});

/** A journal this process wrote as its own write store does; `before` takes the writer's mark away, as a file from before #1444 has none. @param {string} file @param {{ before?: boolean, minutes?: number, repo?: string | null }} [o] */
function writtenHere(file, { before = false, minutes = -60, repo = null } = {}) {
  const db = readyJournal(openDatabase(file));
  insertRows('trains', [{ ...trainStateRow({ train: 7, state: 'running', source: 'local', recordedAt: at(minutes) }), repo }], { idOf: () => `here:${minutes}`, db, now: () => NOW + minutes * 60_000 });
  if (before) db.exec("DELETE FROM _meta WHERE key = 'written_here'");
}

/** #1474: a writer from before it. @param {string} file @param {Parameters<typeof writtenHere>[1]} [o] */
function writtenByOld(file, o) {
  const db = openDatabase(file);
  const pulled = /** @type {any} */ (db.prepare("SELECT value FROM _meta WHERE key = 'pulled_copy'").get()).value;
  db.exec("DELETE FROM _meta WHERE key = 'pulled_copy'");
  writtenHere(file, o);
  db.prepare("INSERT INTO _meta (key, value) VALUES ('pulled_copy', ?)").run(pulled);
}

// protects: a journal written here (RT_GCP_PROJECT=none, then a project) emptied by its first pull's full load (#1444 L3 a)
test('a pull never copies into a journal written here: one with rows and no copy mark, or with its writer\'s mark, is refused and kept; the others are pulled', async () => {
  const bq = cloud({ trains: [{ event_id: 'cloud', train_issue: 1, recorded_at: at(-30), repo: ME }] });
  const [old, marked, fresh, unpulled] = [target(), target(), target(), target()];
  writtenHere(old.file, { before: true });
  writtenHere(marked.file);
  insertRows('settings_snapshots', [{ digest: 'd1', key: 'k', level: 'system', source: 'local', recorded_at: at(-60) }], { idOf: () => 'd1:k', db: readyJournal(openDatabase(unpulled.file)) });
  const r = await pullAt(bq, [old, marked, fresh, unpulled], 0, { tables: ['trains'] });
  assert.deepEqual([r.failed, r.refused], [[], [old.file, marked.file]], 'rows of a table the pull never replaces (NOT_PULLED) neither mark nor refuse a copy');
  assert.equal(local(unpulled.file, 'SELECT COUNT(*) FROM settings_snapshots'), 1);
  assert.match(r.lines[0], /^FAIL {2}journal \S+: its trains rows were written here, never pulled: move it aside, and the next pull lays a fresh copy$/);
  assert.match(r.lines[1], /^FAIL {2}journal \S+: a journal written here since \S+, never a copy: move it aside/);
  for (const t of [old, marked]) assert.deepEqual([local(t.file, "SELECT COUNT(*) FROM trains WHERE event_id = '7:state:running'"), local(t.file, 'SELECT COUNT(*) FROM trains'), local(t.file, 'SELECT COUNT(*) FROM _synced')], [1, 1, 0], t.file);
  assert.equal(local(fresh.file, "SELECT COUNT(*) FROM trains WHERE event_id = 'cloud'"), 1);
  assert.deepEqual((await pullAt(bq, [fresh], 5, { tables: ['trains'] })).refused, [], "a copy's own mark lets every later pull in");
});

// protects: a pull in flight while another deployment's journal turns local (its switch to none, its --remove) deleting the rows it writes now (#1444 L3 b, C3)
test("a row a copy's own writer adds while a pull runs is never deleted: that copy leaves the run at once, the other is pulled", async () => {
  const bq = cloud({ trains: [{ event_id: 'a', train_issue: 1, recorded_at: at(-30), repo: ME }, { event_id: 'o', train_issue: 1, recorded_at: at(-30), repo: OTHER }] });
  const mine = target();
  const theirs = target({ repo: OTHER, first: false, source: `example-project.example_dataset ${OTHER}` });
  assert.deepEqual((await pullAt(bq, [mine, theirs], 0, { tables: ['trains', 'cars'] })).refused, []);
  bq.on.refuse = (sql) => {
    if (sql.startsWith('SELECT *') && !local(theirs.file, "SELECT COUNT(*) FROM _meta WHERE key = 'written_here'")) writtenByOld(theirs.file, { minutes: 4, repo: OTHER });
    return false;
  };
  const r = await pullAt(bq, [mine, theirs], 5, { tables: ['trains', 'cars'] });
  assert.deepEqual([r.failed, r.refused], [[], [theirs.file]]);
  assert.deepEqual(openDatabase(theirs.file).prepare('SELECT event_id FROM trains ORDER BY event_id').all().map((row) => row.event_id), ['7:state:running', 'o'], 'inside the window the pull replaced');
  assert.equal(local(theirs.file, "SELECT COUNT(*) FROM _synced WHERE synced_at = ?", at(5)), 0);
  assert.equal(local(mine.file, "SELECT COUNT(*) FROM _synced WHERE synced_at = ?", at(5)), 2);
});

const HOLDER = `import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync(process.argv[1]);
const count = () => db.prepare('SELECT COUNT(*) AS n FROM trains').get().n;
db.exec('BEGIN');
const before = count();
console.log('ready');
process.stdin.once('data', () => {
  db.exec('COMMIT');
  console.log(JSON.stringify({ before, after: count(), check: db.prepare('PRAGMA integrity_check').get().integrity_check }));
  db.close();
});`;

/** @param {string} file */
function holder(file) {
  const child = spawn(process.execPath, ['--no-warnings', '--input-type=module', '-e', HOLDER, file], { stdio: ['pipe', 'pipe', 'inherit'] });
  let out = '';
  const ready = new Promise((resolve) =>
    child.stdout.on('data', (d) => {
      out += d;
      if (out.includes('ready\n')) resolve(undefined);
    }),
  );
  const done = new Promise((resolve) => child.on('exit', () => resolve(JSON.parse(out.split('\n')[1]))));
  return {
    ready,
    release: () => {
      child.stdin.end('go\n');
      return done;
    },
  };
}

/** @param {string} file @param {string} sql */
const inMainFile = (file, sql) => {
  const url = pathToFileURL(file);
  url.searchParams.set('immutable', '1');
  const db = new (loadSqlite().DatabaseSync)(url, { readOnly: true });
  try {
    return Number(Object.values(/** @type {object} */ (db.prepare(sql).get()))[0]);
  } finally {
    db.close();
  }
};

// protects: a copy written here refused for hours, its WAL's rows lost, or a reader's open connection broken by the heal (#1474)
test('a copy written here is set aside whole by the next pull, its WAL rows kept, and laid again; a process holding it open reads on', async () => {
  const bq = cloud({ trains: [{ event_id: 'cloud', train_issue: 1, recorded_at: at(-30), repo: ME }], cars: stamped(RAILGUN_CASE.cars).map((r) => ({ ...r, repo: ME })) });
  const me = target();
  assert.deepEqual((await pullAt(bq, [me], 0, { tables: ['trains', 'cars'] })).failed, []);
  openDatabase(me.file).exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA wal_autocheckpoint = 0');
  writtenByOld(me.file, { minutes: 2 });
  assert.equal(inMainFile(me.file, "SELECT COUNT(*) FROM trains WHERE event_id = '7:state:running'"), 0, 'the row written here is committed in the WAL alone');
  const reader = holder(me.file);
  await reader.ready;
  const r = await pullAt(bq, [me], 5, { tables: ['trains', 'cars'] });
  assert.deepEqual(await reader.release(), { before: 2, after: 1, check: 'ok' });
  assert.deepEqual([r.failed, r.refused], [[], []], r.lines.join('\n'));
  const aside = `${me.file}.written-${at(2).replace(/:/g, '-')}`;
  assert.equal(r.lines[0], `HEAL  journal ${me.file}: a copy written here since ${at(2)}, set aside whole as ${aside} (${2 + RAILGUN_CASE.cars.length} rows, 1 newer than the pull's watermarks), and laid again from BigQuery`);
  assert.deepEqual([local(me.file, 'SELECT COUNT(*) FROM trains'), local(me.file, "SELECT COUNT(*) FROM _meta WHERE key = 'written_here'"), local(me.file, "SELECT COUNT(*) FROM _meta WHERE key = 'pulled_copy'")], [1, 0, 1], 'BigQuery\'s rows alone, still a copy');
  assert.equal(pullReady({ file: me.file, source: () => me.source, tables: ['trains', 'cars'] }), true);
  assert.deepEqual([inMainFile(aside, "SELECT COUNT(*) FROM trains WHERE event_id = '7:state:running'"), inMainFile(aside, 'SELECT COUNT(*) FROM cars'), inMainFile(aside, "SELECT COUNT(*) FROM _meta WHERE key = 'written_here'")], [1, RAILGUN_CASE.cars.length, 1]);
  assert.deepEqual([fs.existsSync(`${aside}-wal`), fs.existsSync(`${aside}-shm`), fs.existsSync(`${aside}.part`)], [false, false, false], 'the aside is whole in its own file, with no WAL to pair');
  assert.deepEqual((await pullAt(bq, [me], 10, { tables: ['trains', 'cars'] })).lines.filter((l) => !l.startsWith('OK')), []);
});

// protects: a set-aside cut short, or one a writer's row landed in, that emptied the copy all the same (#1474)
test('a set-aside cut short, or one a row lands in, leaves the copy as it was; the next pull sets it aside again', async () => {
  const bq = cloud({ trains: [{ event_id: 'cloud', train_issue: 1, recorded_at: at(-30), repo: ME }] });
  const me = target();
  await pullAt(bq, [me], 0, { tables: ['trains'] });
  writtenByOld(me.file, { minutes: 2 });
  const whenOf = () => 'recorded_at';
  const intact = () => [local(me.file, 'SELECT COUNT(*) FROM trains'), local(me.file, "SELECT COUNT(*) FROM _meta WHERE key = 'written_here'"), local(me.file, 'SELECT COUNT(*) FROM _synced')];
  assert.throws(() => setAsideCopy(me.file, { whenOf, copied: () => assert.fail('killed') }), /killed/);
  assert.deepEqual(intact(), [2, 1, 1]);
  assert.throws(() => setAsideCopy(me.file, { whenOf, copied: () => writtenByOld(me.file, { minutes: 3 }) }), /rows came while it was copied aside: it stays as it was/);
  assert.equal(fs.readdirSync(path.dirname(me.file)).filter((f) => f.startsWith(`${path.basename(me.file)}.written-`)).length, 1, "the refused one's aside is removed, the cut-short one's kept");
  assert.deepEqual(intact(), [3, 1, 1]);
  const r = await pullAt(bq, [me], 5, { tables: ['trains'] });
  assert.match(r.lines[0], /set aside whole as \S+\.written-\S+-1 \(3 rows, 2 newer than the pull's watermarks\)/);
  assert.equal(setAsideCopy(target().file, { whenOf }), null, 'a file that is no copy written here is left alone');
});

// protects: a heal that fails on every real copy, whose replaced windows left rowid gaps that VACUUM may renumber (#1474, round 1)
test('a copy whose windows were replaced, a row gone below the top, heals all the same', async () => {
  const bq = cloud({ trains: ['a', 'b', 'c'].map((id, i) => ({ event_id: id, train_issue: 1, recorded_at: at(-30 + i), repo: ME })) });
  const me = target();
  await pullAt(bq, [me], 0, { tables: ['trains'] });
  bq.db.exec("DELETE FROM trains WHERE event_id = 'a'");
  await pullAt(bq, [me], 5, { tables: ['trains'] });
  writtenByOld(me.file, { minutes: 6 });
  const r = await pullAt(bq, [me], 10, { tables: ['trains'] });
  assert.deepEqual([r.refused, r.failed], [[], []], r.lines.join('\n'));
  assert.match(r.lines[0], /^HEAL {2}journal \S+: a copy written here since \S+, set aside whole as \S+ \(3 rows, 1 newer than the pull's watermarks\)/);
});

// protects: a process under RT_GCP_PROJECT=none writing into the pull's copy, the night of #1474, or refusing in words that hide the switch
test('a process under RT_GCP_PROJECT=none never writes into the pull\'s copy: it fails naming where the none came from, and the next pull lays the copy', async () => {
  const bq = cloud({ trains: [{ event_id: 'cloud', train_issue: 1, recorded_at: at(-30), repo: ME }] });
  const home = fs.mkdtempSync(path.join(dir, 'home-'));
  const me = target({ file: path.join(home, '.rational-trains', 'journal.db') });
  await pullAt(bq, [me], 0, { tables: ['trains'] });
  const settings = fs.mkdtempSync(path.join(dir, 'settings-'));
  fs.writeFileSync(path.join(settings, 'dispatch.env'), 'RT_GCP_PROJECT=none\n');
  const write = `const { appendRows, trainStateRow } = await import(${JSON.stringify(pathToFileURL(path.join(systemRoot(), 'quality', 'journal.mjs')).href)});
try { await appendRows('trains', [trainStateRow({ train: 7, state: 'running', source: 'local' })], { token: 'sqlite' }); console.log('written'); } catch (error) { console.log(error.code, error.message); }`;
  const run = (/** @type {Record<string, string>} */ env) => spawnSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', write], { encoding: 'utf8', env: { ...process.env, HOME: home, RT_TEST_REAL_HOME: home, ...env } }).stdout.trim();
  const fromEnv = run({ RT_GCP_PROJECT: 'none' });
  assert.match(fromEnv, /^INTO_COPY RT_GCP_PROJECT=none, from this process's environment, makes the SQLite journal this process's write store, and \S+journal\.db is the pull's copy of BigQuery since \S+: nothing is written into it\./);
  const fromFile = run({ RT_GCP_PROJECT: '', RT_LOCAL_SETTINGS_DIR: settings });
  assert.match(fromFile, new RegExp(`^INTO_COPY RT_GCP_PROJECT=none, from ${path.join(settings, 'dispatch.env')}, line 1, makes`));
  assert.deepEqual([local(me.file, 'SELECT COUNT(*) FROM trains'), local(me.file, "SELECT COUNT(*) FROM _meta WHERE key = 'written_here'")], [1, 0]);
  assert.deepEqual((await pullAt(bq, [me], 5, { tables: ['trains'] })).lines.filter((l) => !l.startsWith('OK')), []);
});

// protects: reads turned local over a half-copied table, or an interrupted bootstrap's rows doubled when it runs again
test('a bootstrap cut short leaves its table unmarked and the reads on BigQuery; the next run completes it, span by span', async () => {
  const bq = cloud({ cars: RAILGUN_CASE.cars.map((r, i) => ({ ...r, recorded_at: at(-(i + 1) * 24 * 60), repo: ME })) });
  const me = target();
  let fetched = 0;
  bq.on.refuse = (sql) => sql.startsWith('SELECT *') && sql.includes('.cars`') && (fetched += 1) === 2;
  const cut = await pullAt(bq, [me], 0, { chunkRows: 1 });
  assert.deepEqual(cut.failed, ['cars']);
  assert.match(cut.lines.find((l) => l.startsWith('FAIL')) ?? '', /^FAIL {2}table cars: query: 403 Quota exceeded$/);
  assert.equal(local(me.file, "SELECT COUNT(*) FROM _synced WHERE tbl = 'cars'"), 0);
  assert.equal(pullReady({ file: me.file, source: () => me.source }), false);
  bq.on.refuse = () => false;
  const done = await pullAt(bq, [me], 5, { chunkRows: 1 });
  assert.deepEqual(done.failed, []);
  assert.equal(pullReady({ file: me.file, source: () => me.source }), true);
  assert.equal(local(me.file, 'SELECT COUNT(*) FROM cars'), RAILGUN_CASE.cars.length);
  assert.equal(bq.sent.filter((sql) => sql.startsWith('SELECT *') && sql.includes('.cars`')).length, 2 + RAILGUN_CASE.cars.length, 'a span per day, each fetched before its window is replaced');
});

// protects: the first deployment's copy keeping NULL repos that backfillRepo() set in BigQuery, or another dataset's copy reloaded
test('after the repo backfill the touched table is reloaded in full while reads stay local; a copy of another dataset is left alone', async () => {
  const bq = cloud(caseRows());
  const me = target();
  await pullAt(bq, [me], 0);
  bq.db.prepare('UPDATE cars SET repo = ? WHERE repo IS NULL').run(ME);
  assert.equal(reloadMirror(['cars'], { file: me.file, project: 'other-project' }), 0);
  assert.equal(reloadMirror(['cars', 'not_pulled_here'], { file: me.file }), 1);
  assert.equal(pullReady({ file: me.file, source: () => me.source }), true);
  const r = await pullAt(bq, [me], 5, { tables: ['cars'] });
  assert.match(r.lines[0], /^OK {4}table cars: loaded in full/);
  assert.deepEqual([local(me.file, 'SELECT COUNT(*) FROM cars WHERE repo IS NULL'), local(me.file, 'SELECT COUNT(*) FROM cars WHERE repo = ?', ME)], [0, RAILGUN_CASE.cars.length]);
  assert.equal(reloadMirror(['cars'], { file: path.join(dir, 'none.db') }), 0);
});

// protects: a pull that empties or overwrites a journal it does not copy, or a CLI that takes an unknown flag
test('an installation without Google Cloud pulls nothing, and the CLI refuses what it does not know', async () => {
  const env = { ...process.env, RT_GCP_PROJECT: 'none' };
  const r = spawnSync(process.execPath, [path.join(systemRoot(), 'quality', 'journal-pull.mjs')], { encoding: 'utf8', env });
  assert.deepEqual([r.status, r.stdout.trim()], [0, 'SKIP  the journal is local here (RT_GCP_PROJECT=none): nothing to pull'], r.stderr);
  const lines = [];
  assert.equal(await main(['--all'], { log: (l) => lines.push(l) }), 2);
  assert.deepEqual(lines, ['FAIL  usage: node rational-trains/quality/journal-pull.mjs [--count]']);
});

// protects: an unchanged table read stale while its pulls succeed, or a failed pull that refreshes its age (#1336, the grill's G8)
test('synced_at: every successful pull of an unchanged table advances it past fifteen minutes; failed pulls never do, and it goes stale', async () => {
  const bq = cloud(caseRows());
  const me = target();
  const fresh = (/** @type {number} */ minutes) => freshness({ file: me.file, source: () => me.source, store: 'sqlite', write: 'bigquery', now: () => NOW + minutes * 60_000, limit: STALE_MS });
  for (const m of [0, 5, 10, 15, 20]) {
    assert.deepEqual((await pullAt(bq, [me], m)).failed, []);
    assert.deepEqual([syncedAt({ file: me.file, source: () => me.source }), fresh(m).stale], [at(m), false], `pull at ${m} min`);
  }
  bq.on.refuse = (sql) => sql.includes('.cars`');
  assert.deepEqual((await pullAt(bq, [me], 25)).failed, ['cars']);
  assert.equal(syncedAt({ file: me.file, source: () => me.source }), at(20), 'the oldest table, the one that failed');
  bq.on.refuse = () => true;
  for (const m of [30, 35, 36]) assert.ok((await pullAt(bq, [me], m)).failed.length);
  assert.deepEqual([fresh(35).synced_at, fresh(35).stale], [at(20), false], 'fifteen minutes is not yet stale');
  const late = fresh(36);
  assert.deepEqual([late.store, late.synced_at, late.stale], ['sqlite', at(20), true]);
  assert.match(String(late.why), /over 15 minutes ago/);
  assert.equal(STALE_MS, 15 * 60_000);
});

// protects: a cold start that claims a local copy, or a journal written here reported as behind (#1336)
test('freshness: no complete copy reads BigQuery and says why; a journal written here or read whole from BigQuery is never stale', () => {
  const cold = freshness({ store: 'bigquery', write: 'bigquery', file: path.join(dir, 'never.db') });
  assert.deepEqual([cold.store, cold.synced_at, cold.stale], ['bigquery', null, false]);
  assert.match(String(cold.why), /no complete local copy/);
  assert.deepEqual(freshness({ store: 'sqlite', write: 'sqlite' }), { store: 'sqlite', synced_at: null, stale: false, why: null });
  assert.equal(syncedAt({ file: path.join(dir, 'never.db') }), null, 'no file');
  const half = target();
  openDatabase(half.file).close();
  const missing = freshness({ file: half.file, source: () => half.source, store: 'sqlite', write: 'bigquery', now: () => NOW });
  assert.deepEqual([missing.synced_at, missing.stale], [null, true], 'a copy with a table never pulled is never fresh');
});

/** readStoreOf() over `me`'s copy at NOW + `minutes`. @param {{ file: string, source: string }} me @param {number} minutes @param {any} [held] @param {'bigquery' | 'sqlite'} [write] */
const storeAt = (me, minutes, held, write = 'bigquery') =>
  readStoreOf({ write, ready: () => pullReady({ file: me.file, source: () => me.source }), syncedAt: () => syncedAt({ file: me.file, source: () => me.source }), now: NOW + minutes * 60_000, held, limit: STALE_MS });

// protects: a copy that stopped advancing read as current, the night of #1474 (#1486)
test('readStore: a copy synced 5 minutes ago is read; one an hour old, missing a merged car, is not, and freshness says why', async () => {
  const bq = cloud(caseRows());
  const me = target();
  await pullAt(bq, [me], 0);
  assert.equal(storeAt(me, 5).store, 'sqlite');
  bq.add('cars', [{ pr: 9486, recorded_at: at(10), car_issue: 9485, train_issue: 9484, state: 'MERGED', branch: 'fix/9485-x', repo: ME }]);
  bq.on.refuse = () => true;
  for (const m of [15, 30, 45, 60]) assert.ok((await pullAt(bq, [me], m)).failed.length);
  assert.deepEqual([local(me.file, 'SELECT COUNT(*) FROM cars WHERE pr = 9486'), storeAt(me, 60).store], [0, 'bigquery'], 'the frozen copy lacks the merge, and is not read');
  const read = freshness({ file: me.file, source: () => me.source, store: 'bigquery', write: 'bigquery', now: () => NOW + 60 * 60_000, limit: STALE_MS });
  assert.deepEqual([read.synced_at, read.stale], [at(0), false]);
  assert.match(String(read.why), /last synced .+, over 15 minutes ago: read from BigQuery/);
  assert.deepEqual([storeAt(me, 60, undefined, 'sqlite').store, storeAt(target(), 0).store], ['sqlite', 'bigquery'], 'a journal written here; no copy');
});

// protects: a long-lived process that keeps reading a copy gone stale, or flips back to it once it heals (#1486)
test('readStoreOf over one process: kept within the minute, BigQuery once stale, and BigQuery after the copy heals', () => {
  let synced = at(0);
  const ask = (/** @type {number} */ ms, /** @type {any} */ held) => readStoreOf({ write: 'bigquery', ready: () => true, syncedAt: () => synced, now: NOW + ms, held, limit: STALE_MS });
  const first = ask(0);
  assert.deepEqual(first, { store: 'sqlite', at: NOW });
  synced = at(-60);
  assert.equal(ask(RECHECK_MS, first), first, 'not checked again within the minute');
  const turned = ask(RECHECK_MS + 1, first);
  assert.equal(turned.store, 'bigquery');
  synced = at(1);
  assert.equal(ask(RECHECK_MS * 10, turned), turned, 'never back to the copy');
  synced = at(0);
  assert.deepEqual([ask(STALE_MS).store, ask(STALE_MS + 1).store], ['sqlite', 'bigquery'], 'STALE_MS is the edge');
  assert.equal(readStoreOf({ write: 'bigquery', ready: () => false, syncedAt: () => assert.fail('not read without a bootstrap'), now: NOW }).store, 'bigquery');
});

// protects: an operation that mixes the copy's rows with BigQuery's, or reuses the copy's token on BigQuery (#1486)
test('onOneStore: a read whose store turns runs again on BigQuery; one that holds runs once', async () => {
  const stores = (/** @type {any[]} */ ...seq) => () => (seq.length > 1 ? seq.shift() : seq[0]);
  /** @type {string[]} */
  const runs = [];
  const got = await onOneStore(async (store) => (runs.push(store), store), { store: stores('sqlite', 'bigquery') });
  assert.deepEqual([got, runs], ['bigquery', ['sqlite', 'bigquery']]);
  const token = await onOneStore(async (store) => { if (store === 'sqlite') throw new Error("a BigQuery read was given the local journal's token"); return 'fresh token'; }, { store: stores('sqlite', 'bigquery') });
  assert.equal(token, 'fresh token');
  let once = 0;
  assert.equal(await onOneStore(async () => (once += 1), { store: stores('sqlite') }), 1);
  await assert.rejects(onOneStore(async () => { throw new Error('down'); }, { store: stores('bigquery') }), /down/);
});

// protects: a child that reads the healed copy after its parent's earlier child read BigQuery (#1486)
test('querySync: once a child reads BigQuery, the next children are told to read it too', () => {
  /** @type {string[][]} */
  const calls = [];
  const spawn = (/** @type {string} */ _node, /** @type {string[]} */ args) => (calls.push(args.slice(1)), { status: 0, stdout: `${JSON.stringify({ rows: [], journal: { store: calls.length === 1 ? 'bigquery' : 'sqlite' } })}\n` });
  querySync('SELECT 1', { spawn: /** @type {any} */ (spawn) });
  querySync('SELECT 1', { spawn: /** @type {any} */ (spawn) });
  querySync('SELECT 1', { spawn: /** @type {any} */ (spawn), from: 'write' });
  assert.deepEqual(calls, [['--query'], ['--query', '--from-bigquery'], ['--query', '--from-write']]);
});

/** A copy with this checkout's views and materialised twins, as the pull's own journal holds them. */
const viewed = () => {
  const t = target();
  readyJournal(openDatabase(t.file));
  return t;
};
/** @param {string} file @param {string} sql */
const rowsOf = (file, sql) => benchRows({ file, sql });
const builtGen = (/** @type {string} */ file, /** @type {string} */ name) => local(file, 'SELECT gen FROM _mv WHERE name = ?', name);
const materialised = (/** @type {string[]} */ lines) => lines.find((l) => l.startsWith('OK    materialised')) ?? '';

// protects: a materialised twin left with rows older than the pull that changed its table, or rebuilt by a pull that changed nothing (#1600)
test('a pull that adds car_events rows rebuilds mv_car_events_latest, one that reads its overlap again leaves it, and a table behind any writer is never read', async () => {
  const bq = cloud(caseRows());
  const me = viewed();
  const first = await pullAt(bq, [me], 0);
  assert.match(materialised(first.lines), /\bcar_events_latest\b/, first.lines.join('\n'));
  const gen = builtGen(me.file, 'car_events_latest');
  const again = await pullAt(bq, [me], 5);
  assert.equal(materialised(again.lines), '', 'an overlap read again changes no row');
  assert.equal(builtGen(me.file, 'car_events_latest'), gen);
  bq.add('car_events', [{ event_id: 'late', pr: 9601, stage: 'status_ready', ts: at(-1), recorded_at: at(-1), repo: ME }]);
  const changed = await pullAt(bq, [me], 10);
  assert.match(materialised(changed.lines), /\bcar_events_latest\b/);
  assert.doesNotMatch(materialised(changed.lines), /\bcars_latest\b/, 'cars did not change');
  const live = () => rowsOf(me.file, "SELECT event_id FROM car_events_latest WHERE event_id = 'late'").length;
  assert.deepEqual([live(), local(me.file, "SELECT COUNT(*) FROM mv_car_events_latest WHERE event_id = 'late'")], [1, 1]);
  openDatabase(me.file).exec("DELETE FROM car_events WHERE event_id = 'late'");
  assert.deepEqual([live(), local(me.file, "SELECT COUNT(*) FROM mv_car_events_latest WHERE event_id = 'late'")], [0, 1], "a writer that knows nothing of _gen (an older pull): the view's own SQL answers");
});

// protects: a cache that outlives a deletion committed by a recount when the rest of the pull fails (the grill of #1600)
test('a recount that only deletes, then a failed fetch: every read after it reflects the deletion, before the refresh and after', async () => {
  const bq = cloud(caseRows());
  const me = viewed();
  await pullAt(bq, [me], 0);
  const gone = String(bq.db.prepare("SELECT event_id FROM car_events WHERE repo = ? ORDER BY event_id LIMIT 1").get(ME)?.event_id);
  const read = () => rowsOf(me.file, `SELECT COUNT(*) AS n FROM car_events_latest WHERE event_id = '${gone}'`)[0].n;
  assert.equal(read(), '1');
  bq.db.prepare('DELETE FROM car_events WHERE event_id = ?').run(gone);
  bq.on.refuse = (sql) => sql.startsWith('SELECT *') && sql.includes('.car_events`') && !sql.includes('@to');
  /** @type {string[]} */
  const seen = [];
  /** @type {string[]} */
  const lines = [];
  const log = (/** @type {string} */ l) => {
    if (l.startsWith('FAIL  table car_events')) seen.push(read(), local(me.file, 'SELECT COUNT(*) FROM mv_car_events_latest WHERE event_id = ?', gone));
    lines.push(l);
  };
  const r = await pullAt(bq, [me], 5, { count: true, tables: ['car_events'], log });
  assert.deepEqual(r.failed, ['car_events'], lines.join('\n'));
  assert.ok(lines.some((l) => l.startsWith('OK    materialised') && /\bcar_events_latest\b/.test(l)), lines.join('\n'));
  assert.deepEqual([...seen, read()], ['0', 1, '0'], 'between the deletion and the refresh, its old row still in the table, and after it');
});

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
