// A stand-in BigQuery journal (#1335, #1341): an SQLite journal that runs the queries sent to BigQuery's REST API and
// answers as it does, takes insertAll's rows and gives tables.get a table's schema; any other request is refused, never sent.
// With BQ_JOURNAL_FILE set (NODE_OPTIONS=--import) it is a child's fetch over that file, each request a line of
// BQ_JOURNAL_LOG, and a query BQ_JOURNAL_REFUSE (a regular expression) matches is refused as a quota is; a URL that starts with
// BQ_JOURNAL_PASS goes to the real fetch (#2230: a launcher's own store).
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { openDatabase } from '../../../lib/sqlite.mjs';
import { insertRows, readyJournal } from '../../../quality/sqlite-journal.mjs';
import { tableSchema } from '../../../quality/sqlite-schema.mjs';

const HOST = 'https://bigquery.googleapis.com/bigquery/v2/projects/example-project';
const QUERIES = `${HOST}/queries`;
const TABLE = /^https:\/\/bigquery\.googleapis\.com\/bigquery\/v2\/projects\/example-project\/datasets\/example_dataset\/tables\/(\w+)(\/insertAll)?$/;

/** @param {string} v */
const canonical = (v) => {
  assert.match(v, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3}\+00$/, "TIMESTAMP()'s canonical text");
  return v;
};

/** BigQuery's REST cell, by the column's declared type: a TIMESTAMP in epoch seconds, a repeated cell a list of { v }. @param {unknown} v @param {string | null} type */
function cell(v, type) {
  if (v == null) return null;
  if (type === 'TEXT_ARRAY') return JSON.parse(String(v)).map((/** @type {unknown} */ e) => ({ v: String(e) }));
  if (type === 'TIMESTAMP') return Number(v).toExponential().replace('e+', 'E');
  if (type === 'BOOL') return v ? 'true' : 'false';
  return String(v);
}

/** @param {number} status @param {unknown} body */
const answer = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/**
 * @param {Record<string, Record<string, unknown>[]>} [rows] by table
 * @param {{ file?: string, seen?: (request: { method: string, table: string | null, query: string | null, status: number }) => void }} [o] the journal file, ':memory:' by default
 */
export function cloud(rows = {}, { file = ':memory:', seen = () => {} } = {}) {
  const db = readyJournal(openDatabase(file));
  let n = 0;
  const add = (/** @type {string} */ table, /** @type {Record<string, unknown>[]} */ list) => insertRows(table, list.map((r) => ({ source: 'fixture', ...r })), { idOf: () => `${process.pid}:${(n += 1)}`, db });
  for (const [table, list] of Object.entries(rows)) add(table, list);
  /** @type {string[]} */
  const sent = [];
  /** @type {{ method: string, table: string | null, query: string | null, status: number }[]} */
  const requests = [];
  /** @type {{ refuse: (sql: string) => boolean }} */
  const on = { refuse: () => false };

  /** @param {{ query: string, queryParameters?: any[] }} body */
  const queried = ({ query, queryParameters = [] }) => {
    sent.push(query);
    if (on.refuse(query)) return answer(403, { error: { message: 'Quota exceeded' } });
    const stamps = new Set([...query.matchAll(/TIMESTAMP\(@(\w+)\)/g)].map((m) => m[1]));
    const params = Object.fromEntries(queryParameters.map((p) => [p.name, stamps.has(p.name) ? Date.parse(canonical(p.parameterValue.value).replace(' ', 'T').replace(/\+00$/, 'Z')) / 1000 : p.parameterValue.value]));
    const text = query
      .replace(/`example-project\.example_dataset\.(\w+)`/g, '"$1"')
      .replace(/TIMESTAMP\(@(\w+)\)/g, '@$1')
      .replace(/FORMAT_TIMESTAMP\('%Y-%m-%d', (\w+)\)/g, "strftime('%Y-%m-%d', $1, 'unixepoch')");
    let statement;
    try {
      statement = db.prepare(text);
    } catch (error) {
      return answer(400, { error: { message: `the stand-in cannot run this query: ${/** @type {Error} */ (error).message}` } });
    }
    const columns = statement.columns();
    const got = statement.all(Object.fromEntries(Object.entries(params).filter(([name]) => text.includes(`@${name}`))));
    return answer(200, { jobComplete: true, schema: { fields: columns.map((c) => ({ name: c.name })) }, rows: got.map((row) => ({ f: columns.map((c) => ({ v: cell(row[c.name], c.type) })) })) });
  };

  /** @param {string} table @param {boolean} insert @param {any} body */
  const tabled = (table, insert, body) => {
    let fields;
    try {
      fields = tableSchema(table);
    } catch {
      return answer(404, { error: { message: `Not found: Table example-project:example_dataset.${table}` } });
    }
    if (!insert) return answer(200, { schema: { fields } });
    const byJson = new Map(body.rows.map((/** @type {any} */ r) => [r.json, String(r.insertId)]));
    insertRows(table, body.rows.map((/** @type {any} */ r) => r.json), { idOf: (row) => /** @type {string} */ (byJson.get(row)), db });
    return answer(200, {});
  };

  /** @param {string | URL | Request} input @param {RequestInit} [init] */
  const fetchImpl = async (input, init = {}) => {
    const url = String(input);
    const method = init.method ?? 'GET';
    const body = init.body == null ? null : JSON.parse(String(init.body));
    const table = TABLE.exec(url);
    const res = url === QUERIES && method === 'POST' ? queried(body) : table ? tabled(table[1], Boolean(table[2]) && method === 'POST', body) : answer(404, { error: { message: `the stand-in answers no ${method} ${url}` } });
    const request = { method, table: table?.[1] ?? null, query: url === QUERIES ? (body?.query ?? null) : null, status: res.status };
    requests.push(request);
    seen(request);
    return res;
  };
  return { db, sent, requests, on, add, fetchImpl, count: (/** @type {string} */ sql, /** @type {(string | number | null)[]} */ ...args) => Number(Object.values(/** @type {object} */ (db.prepare(sql).get(...args)))[0]) };
}

const file = process.env.BQ_JOURNAL_FILE;
if (file) {
  const log = process.env.BQ_JOURNAL_LOG;
  const bq = cloud({}, { file, seen: (request) => log && fs.appendFileSync(log, `${JSON.stringify(request)}\n`) });
  const refuse = process.env.BQ_JOURNAL_REFUSE;
  if (refuse) bq.on.refuse = (sql) => new RegExp(refuse).test(sql);
  const [pass, real] = [process.env.BQ_JOURNAL_PASS, globalThis.fetch];
  globalThis.fetch = (input, init) => (pass && String(input).startsWith(pass) ? real(input, init) : bq.fetchImpl(input, init));
}
