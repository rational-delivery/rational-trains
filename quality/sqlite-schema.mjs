// @ts-check
// node rational-trains/quality/sqlite-schema.mjs --tables [--file <path>]: setup.sh --tables for the SQLite journal,
// the file the state folder's journal.db unless --file names one; run again, it changes nothing.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { stateDir } from '../lib/files.mjs';
import { isMainModule } from '../lib/settings.mjs';
import { openDatabase } from '../lib/sqlite.mjs';

/** @typedef {import('node:sqlite').DatabaseSync} Database */
/** @typedef {{ name: string, type: string, mode?: string, description?: string }} Field */

const JOURNAL_FILE = 'journal.db';
export const SCHEMA_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'schema');

/** @param {string} [dir] the deployment's state folder: one store per installation */
export const journalFile = (dir = stateDir()) => path.join(dir, JOURNAL_FILE);

// STRING is never the declared type: its affinity is NUMERIC, which turns '0042' into 42.
export const TYPES = Object.freeze({ STRING: 'TEXT', INTEGER: 'INTEGER', INT64: 'INTEGER', FLOAT: 'REAL', FLOAT64: 'REAL', NUMERIC: 'NUMERIC', BOOL: 'BOOL', BOOLEAN: 'BOOL', TIMESTAMP: 'TIMESTAMP' });
export const REPEATED = 'TEXT_ARRAY';

/** setup.sh's `table` lines: the partition column, then the clustering columns. */
export const INDEXES = Object.freeze({
  test_runs: ['started_at', 'branch', 'verdict'],
  test_files: ['started_at', 'run_id', 'path'],
  coverage_dirs: ['started_at', 'run_id', 'dir'],
  review_runs: ['recorded_at', 'pr', 'reviewer'],
  findings: ['recorded_at', 'pr', 'reviewer'],
  review_rounds: ['recorded_at', 'pr', 'round'],
  finding_status: ['recorded_at', 'pr', 'finding_key'],
  cars: ['recorded_at', 'pr'],
  car_events: ['ts', 'pr', 'stage'],
  car_costs: ['recorded_at', 'pr'],
  turn_usage: ['recorded_at', 'car_issue', 'execution'],
  locked_tests: ['recorded_at', 'car_issue', 'revision'],
  gemini_runs: ['finished_at', 'pr', 'execution'],
  sweep_runs: ['started_at', 'branch', 'verdict'],
  e2e_runs: ['started_at', 'branch', 'verdict'],
  static_findings: ['started_at', 'tool', 'rule'],
  trains: ['recorded_at', 'train_issue', 'state'],
  train_events: ['recorded_at', 'train_issue', 'stage'],
  manual_steps: ['recorded_at', 'train_issue', 'status'],
  gate_runs: ['recorded_at', 'train_issue', 'verdict'],
  usage_reads: ['recorded_at', 'source', 'usage_from'],
  car_diffs: ['recorded_at', 'pr', 'path'],
  car_commits: ['recorded_at', 'pr', 'sha'],
  car_proofs: ['recorded_at', 'pr', 'head'],
  main_commits: ['recorded_at', 'sha', 'path'],
  probe_runs: ['recorded_at', 'target', 'ok'],
  inbox_ledger: ['recorded_at', 'file'],
  train_inputs: ['said_at', 'train_issue', 'input'],
  benchmark_runs: ['recorded_at', 'set_name', 'arm', 'run_id'],
  settings_snapshots: ['recorded_at', 'digest', 'key'],
  journal_identity: ['recorded_at', 'key'],
  deployment_health: ['recorded_at', 'deployment', 'verdict'],
  notifications: ['recorded_at', 'train_issue', 'kind'],
  owner_messages: ['recorded_at', 'train_issue', 'message_id'],
  finding_actions: ['recorded_at', 'finding_id', 'action'],
  policy_moments: ['recorded_at', 'moment'],
  read_refusals: ['recorded_at', 'source', 'part'],
});

// _synced, the pull's (#1335), one row per pulled table: bootstrapped_at is set only once that table's whole history
// from `source` has landed, empty tables too, never by an incremental pull; synced_at and watermark are the pulls' own.
export const OWN_TABLES = Object.freeze({
  _inserts: 'tbl TEXT NOT NULL, id TEXT NOT NULL, at REAL NOT NULL, PRIMARY KEY (tbl, id)',
  _meta: 'key TEXT PRIMARY KEY, value TEXT',
  _synced: 'tbl TEXT PRIMARY KEY, source TEXT NOT NULL, bootstrapped_at TEXT, synced_at TEXT, watermark TEXT, rows INTEGER',
});

/** The journal's tables the pull never copies (#1335): their readers read the write store. */
export const NOT_PULLED = Object.freeze(['benchmark_runs', 'settings_snapshots']);

/** @param {string} [dir] @returns {string[]} */
export const pulledTables = (dir = SCHEMA_DIR) => journalTables(dir).filter((table) => !NOT_PULLED.includes(table));

/** @param {string} name */
const quoted = (name) => {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(`not a journal name: ${JSON.stringify(name)}`);
  return `"${name}"`;
};

/** @param {Field} field @returns {string} */
export function declaredType(field) {
  if (field.mode === 'REPEATED') return REPEATED;
  const type = /** @type {Record<string, string>} */ (TYPES)[field.type];
  if (!type) throw new Error(`${field.name}: no SQLite type for BigQuery's ${field.type}`);
  return type;
}

/** @param {string} [dir] @returns {string[]} */
export const journalTables = (dir = SCHEMA_DIR) =>
  fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -'.json'.length)).sort();

/** @type {Map<string, readonly Field[]>} */
const schemas = new Map();

/** @param {string} table @param {string} [dir] @returns {readonly Field[]} */
export function tableSchema(table, dir = SCHEMA_DIR) {
  const file = path.join(dir, `${table}.json`);
  let fields = schemas.get(file);
  if (!fields) {
    fields = Object.freeze(JSON.parse(fs.readFileSync(file, 'utf8')));
    schemas.set(file, fields);
  }
  return fields;
}

/** @param {Database} db @param {string} table @returns {string[]} */
const columnsOf = (db, table) => db.prepare('SELECT name FROM pragma_table_info(?)').all(table).map((r) => String(r.name));

/** @param {Field} field */
const column = (field) => `${quoted(field.name)} ${declaredType(field)}`;

/**
 * No column is NOT NULL: the writer checks REQUIRED, so a schema that relaxes one needs no rebuild.
 * @param {Database} db
 * @param {{ dir?: string }} [o]
 * @returns {{ created: string[], added: string[] }} added as `table.column`
 */
export function ensureTables(db, { dir = SCHEMA_DIR } = {}) {
  /** @type {string[]} */
  const created = [];
  /** @type {string[]} */
  const added = [];
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const table of journalTables(dir)) {
      const index = /** @type {Record<string, readonly string[]>} */ (INDEXES)[table];
      if (!index) throw new Error(`${table}: no INDEXES line in quality/sqlite-schema.mjs (setup.sh's table line names its columns)`);
      const fields = tableSchema(table, dir);
      const have = columnsOf(db, table);
      if (!have.length) {
        db.exec(`CREATE TABLE IF NOT EXISTS ${quoted(table)} (${fields.map(column).join(', ')})`);
        created.push(table);
      }
      for (const field of have.length ? fields.filter((f) => !have.includes(f.name)) : []) {
        db.exec(`ALTER TABLE ${quoted(table)} ADD COLUMN ${column(field)}`);
        added.push(`${table}.${field.name}`);
      }
      const [at, ...by] = index;
      db.exec(`CREATE INDEX IF NOT EXISTS ${quoted(`${table}_at`)} ON ${quoted(table)} (${quoted(at)})`);
      db.exec(`CREATE INDEX IF NOT EXISTS ${quoted(`${table}_by`)} ON ${quoted(table)} (${[...by, at].map(quoted).join(', ')})`);
    }
    for (const [table, columns] of Object.entries(OWN_TABLES)) {
      if (columnsOf(db, table).length) continue;
      db.exec(`CREATE TABLE ${quoted(table)} (${columns})`);
      created.push(table);
    }
    db.exec('CREATE INDEX IF NOT EXISTS "_inserts_at" ON "_inserts" ("at")');
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return { created, added };
}

const USAGE = 'usage: node rational-trains/quality/sqlite-schema.mjs --tables [--file <path>]';

/** @param {string[]} argv @returns {number} */
function main(argv) {
  const file = argv.length === 3 && argv[1] === '--file' ? argv[2] : argv.length === 1 ? null : undefined;
  if (argv[0] !== '--tables' || file === undefined) {
    console.log(`FAIL  ${USAGE}`);
    return 2;
  }
  try {
    const target = file ?? journalFile();
    const { created, added } = ensureTables(openDatabase(target));
    console.log(`OK    journal ${path.resolve(target)}`);
    for (const table of [...journalTables(), ...Object.keys(OWN_TABLES)]) {
      const columns = added.filter((a) => a.startsWith(`${table}.`)).map((a) => a.slice(table.length + 1));
      console.log(`OK    table ${table} ${created.includes(table) ? 'created' : columns.length ? `(columns added: ${columns.join(', ')})` : '(schema up to date)'}`);
    }
    return 0;
  } catch (error) {
    console.log(`FAIL  ${error instanceof Error ? error.message : error}`);
    return 1;
  }
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));
