// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { systemRoot } from '../../lib/system-root.mjs';
import { EXPERIMENTAL, loadSqlite, onWindowsDrive, openDatabase, SqliteRefused } from '../../lib/sqlite.mjs';
import { declaredType, ensureTables, INDEXES, journalFile, journalTables, OWN_TABLES, SCHEMA_DIR, tableSchema, TYPES } from '../../quality/sqlite-schema.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rt-214-'));
const info = (db, table) => db.prepare('SELECT name, type, "notnull" FROM pragma_table_info(?)').all(table).map((c) => ({ ...c }));
const MAPPED = { STRING: 'TEXT', INTEGER: 'INTEGER', INT64: 'INTEGER', FLOAT: 'REAL', FLOAT64: 'REAL', NUMERIC: 'NUMERIC', BOOL: 'BOOL', BOOLEAN: 'BOOL', TIMESTAMP: 'TIMESTAMP' };
const tablesIn = (db) => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((r) => r.name);
const SETUP_LINES = [...fs.readFileSync(path.join(systemRoot(), 'quality', 'setup.sh'), 'utf8').matchAll(/^table (\S+) (\S+) (\S+) "/gm)];
const node = (script, args = []) => spawnSync(process.execPath, ['--input-type=module', '-e', script, ...args], { cwd: systemRoot(), encoding: 'utf8' });
const imports = `import { openDatabase } from './lib/sqlite.mjs'; import { ensureTables } from './quality/sqlite-schema.mjs';`;

test('ensureTables makes the 37 tables, every schema column in order with its mapped type, none NOT NULL, and the second run changes nothing', () => {
  const db = openDatabase(':memory:');
  const tables = journalTables();
  assert.equal(tables.length, 37);
  assert.deepEqual({ ...TYPES }, MAPPED);
  assert.deepEqual(ensureTables(db), { created: [...tables, ...Object.keys(OWN_TABLES)], added: [] });
  assert.deepEqual(tablesIn(db), [...tables, ...Object.keys(OWN_TABLES)].sort());
  for (const table of tables) {
    const want = tableSchema(table).map((f) => ({ name: f.name, type: f.mode === 'REPEATED' ? 'TEXT_ARRAY' : MAPPED[f.type], notnull: 0 }));
    assert.deepEqual(info(db, table), want, table);
  }
  assert.deepEqual(ensureTables(db), { created: [], added: [] });
  assert.equal(declaredType({ name: 'overlap_ids', type: 'STRING', mode: 'REPEATED' }), 'TEXT_ARRAY');
  assert.throws(() => declaredType({ name: 'x', type: 'RECORD' }), /no SQLite type for BigQuery's RECORD/);
});

test("a STRING column keeps '0042' as text, and the declared types name the BigQuery type", () => {
  const db = openDatabase(':memory:');
  ensureTables(db);
  db.prepare('INSERT INTO cars (pr, recorded_at, source, version, set_runs_alone) VALUES (?, ?, ?, ?, ?)').run(7, 1792071163.067, 'sync', '0042', 1);
  assert.deepEqual({ ...db.prepare('SELECT version, recorded_at, typeof(version) AS t FROM cars').get() }, { version: '0042', recorded_at: 1792071163.067, t: 'text' });
  const types = Object.fromEntries(db.prepare('SELECT pr, recorded_at, version, set_runs_alone FROM cars').columns().map((c) => [c.name, c.type]));
  assert.deepEqual(types, { pr: 'INTEGER', recorded_at: 'TIMESTAMP', version: 'TEXT', set_runs_alone: 'BOOL' });
});

test('a field added to the schema is added by ALTER, nullable, and the rows already there keep their values', () => {
  const [before, after] = [tmp(), tmp()];
  for (const dir of [before, after]) fs.cpSync(SCHEMA_DIR, dir, { recursive: true });
  const file = path.join(after, 'cars.json');
  fs.writeFileSync(file, JSON.stringify([...JSON.parse(fs.readFileSync(file, 'utf8')), { name: 'late', type: 'STRING', mode: 'REQUIRED' }]));
  const db = openDatabase(':memory:');
  ensureTables(db, { dir: before });
  db.prepare('INSERT INTO cars (pr, recorded_at, source, title) VALUES (?, ?, ?, ?)').run(7, 1, 'sync', 'kept');
  assert.deepEqual(ensureTables(db, { dir: after }), { created: [], added: ['cars.late'] });
  assert.deepEqual(info(db, 'cars').at(-1), { name: 'late', type: 'TEXT', notnull: 0 });
  assert.deepEqual({ ...db.prepare('SELECT pr, title, late FROM cars').get() }, { pr: 7, title: 'kept', late: null });
});

test("the tables are quality/schema's files and setup.sh's table lines, and INDEXES gives each its partition and clustering columns once", () => {
  const fromSetup = SETUP_LINES.map((m) => m[1]);
  assert.equal(new Set(fromSetup).size, fromSetup.length, 'setup.sh names each table once');
  assert.deepEqual([...fromSetup].sort(), journalTables());
  assert.deepEqual(Object.keys(INDEXES).sort(), journalTables());
  assert.deepEqual(Object.fromEntries(SETUP_LINES.map((m) => [m[1], [m[2], ...m[3].split(',')]])), { ...INDEXES });
  const db = openDatabase(':memory:');
  ensureTables(db);
  const index = (name) => db.prepare('SELECT name FROM pragma_index_info(?)').all(name).map((r) => r.name);
  assert.deepEqual(index('cars_at'), ['recorded_at']);
  assert.deepEqual(index('car_events_by'), ['pr', 'stage', 'ts']);
});

test('ensureTables is one transaction: a schema it cannot map leaves no table behind', () => {
  const dir = tmp();
  fs.cpSync(SCHEMA_DIR, dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'trains.json'), JSON.stringify([{ name: 'x', type: 'GEOGRAPHY', mode: 'NULLABLE' }]));
  const db = openDatabase(':memory:');
  assert.throws(() => ensureTables(db, { dir }), /no SQLite type for BigQuery's GEOGRAPHY/);
  assert.deepEqual(tablesIn(db), []);
});

const stub = ({ aggregate = true, columns = true, version = '3.50.4' } = {}) => {
  class DatabaseSync {
    prepare = () => ({ get: () => ({ v: version }) });
    close() {}
  }
  class StatementSync {}
  if (aggregate) DatabaseSync.prototype.aggregate = () => {};
  if (columns) StatementSync.prototype.columns = () => [];
  return { DatabaseSync, StatementSync };
};

test('the loader refuses, naming Node 24 LTS, a Node without node:sqlite, aggregate(), columns(), or SQLite 3.48', () => {
  const refusals = [
    [() => { throw new Error('No such built-in module: node:sqlite'); }, /has no node:sqlite$/],
    [() => stub({ aggregate: false }), /has no DatabaseSync\.aggregate\(\)$/],
    [() => stub({ columns: false }), /has no StatementSync\.columns\(\)$/],
    [() => stub({ version: '3.47.2' }), /its SQLite is 3\.47\.2, older than 3\.48$/],
  ];
  for (const [require, why] of refusals) {
    assert.throws(() => loadSqlite(require), (error) => error instanceof SqliteRefused && /^the SQLite journal needs Node 24 LTS: /.test(error.message) && why.test(error.message));
  }
  for (const version of ['3.48.0', '3.50.4', '4.0.0']) assert.ok(loadSqlite(() => stub({ version })), version);
});

test('during the load only the experimental warning is dropped; every other passes', async () => {
  const seen = [];
  const listen = (w) => seen.push(w.message);
  process.on('warning', listen);
  const emit = process.emitWarning;
  try {
    loadSqlite(() => {
      process.emitWarning(`${EXPERIMENTAL} and might change at any time`, 'ExperimentalWarning');
      process.emitWarning(new Error(`${EXPERIMENTAL}, as an Error`));
      process.emitWarning('another warning', 'Warning');
      return stub();
    });
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    process.off('warning', listen);
  }
  assert.deepEqual(seen, ['another warning']);
  assert.equal(process.emitWarning, emit, 'put back after the load');
});

test('a process that opens a database prints no ExperimentalWarning, and its own warnings still print', () => {
  const file = path.join(tmp(), 'deep', 'journal.db');
  const r = node(`${imports} const db = openDatabase(process.argv[1]); ensureTables(db); process.emitWarning('a warning of its own'); console.log(db.prepare('PRAGMA journal_mode').get().journal_mode);`, [file]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'wal');
  assert.doesNotMatch(r.stderr, /ExperimentalWarning|SQLite is an experimental/);
  assert.match(r.stderr, /Warning: a warning of its own/);
});

test('importing both modules never loads node:sqlite', () => {
  const r = node(`${imports} console.log(JSON.stringify(process.moduleLoadList.filter((m) => /sqlite/i.test(m))));`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), '[]');
  assert.equal(r.stderr, '');
});

test('openDatabase: one connection per file, the parent folder made, WAL, a busy timeout, NORMAL sync; each :memory: its own', () => {
  const file = path.join(tmp(), 'a', 'b', 'journal.db');
  const db = openDatabase(file);
  assert.equal(openDatabase(path.join(file, '..', 'journal.db')), db);
  assert.notEqual(openDatabase(':memory:'), openDatabase(':memory:'));
  const pragma = (name) => Object.values(db.prepare(`PRAGMA ${name}`).get())[0];
  assert.deepEqual([pragma('journal_mode'), pragma('busy_timeout'), pragma('synchronous')], ['wal', 10000, 1]);
});

test('a file on a Windows drive under WSL is refused; elsewhere, or off WSL, it is not', () => {
  assert.equal(onWindowsDrive('/mnt/c/Users/me/journal.db', true), true);
  assert.equal(onWindowsDrive('/mnt/D', true), true);
  assert.equal(onWindowsDrive('/mnt/cdrom/journal.db', true), false);
  assert.equal(onWindowsDrive('/home/me/.rational-trains/journal.db', true), false);
  assert.equal(onWindowsDrive('/mnt/c/Users/me/journal.db', false), false);
});

test("the journal's file is journal.db in the state folder, and the CLI makes the tables there, then finds them up to date", () => {
  assert.equal(journalFile('/s/deployments/acme'), '/s/deployments/acme/journal.db');
  const file = path.join(tmp(), 'journal.db');
  const run = () => spawnSync(process.execPath, [path.join(systemRoot(), 'quality', 'sqlite-schema.mjs'), '--tables', '--file', file], { encoding: 'utf8' });
  const [first, second] = [run(), run()];
  assert.equal(first.status, 0, first.stdout);
  const lines = first.stdout.trim().split('\n');
  assert.equal(lines[0], `OK    journal ${file}`);
  assert.deepEqual(lines.slice(1), [...journalTables(), ...Object.keys(OWN_TABLES)].map((t) => `OK    table ${t} created`));
  assert.equal(second.stdout.trim().split('\n').slice(1).filter((l) => !l.endsWith('(schema up to date)')).length, 0, second.stdout);
  const bad = spawnSync(process.execPath, [path.join(systemRoot(), 'quality', 'sqlite-schema.mjs'), '--file', file], { encoding: 'utf8' });
  assert.equal(bad.status, 2);
  assert.match(bad.stdout, /^FAIL {2}usage: /);
});
