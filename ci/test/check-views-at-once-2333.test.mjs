import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as later } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { AT_ONCE, dryRunAll, dryRunQueries, dryRunViews, QUERIES } from '../../quality/check-views/queries.mjs';
import { pinZone } from '../../quality/check-views/fixture.mjs';
import { PENDING_COLUMNS } from '../../quality/check-views/unchanged.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TABLES = fs.readdirSync(path.join(ROOT, 'quality/schema')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
const FILES = pinZone(Object.fromEntries(fs.readdirSync(path.join(ROOT, 'quality/views')).filter((f) => f.endsWith('.sql')).map((f) => [f.slice(0, -4), fs.readFileSync(path.join(ROOT, 'quality/views', f), 'utf8')])));
const view = (name, word) => ({ [name]: `CREATE OR REPLACE VIEW \`{{project}}.{{dataset}}.${name}\` AS\nSELECT '${word}' AS x` });
const VIEWS = { ...view('v_first', 'no answer'), ...FILES, ...view('v_broken', 'refused'), ...view('v_early', 'not made'), ...view('v_last', 'planned') };
const bigQuery = (code, message) => new Error(`{ "error": { "code": ${code}, "message": "${message}" } }`);
const NOT_MADE = 'Not found: Table example-project:example_dataset.train_inputs was not found in location EU';

/** The checker's own counts and lines over a stand-in `plan`. */
function checker(plan) {
  const all = new Set([...TABLES, ...Object.keys(VIEWS)]);
  const have = new Map(PENDING_COLUMNS.flatMap((e) => [...e.columns, ...e.views]).map((n) => [n, all]));
  const lines = [];
  const count = { FAIL: 0, HOLD: 0, WAIT: 0 };
  const put = (line) => {
    if (line.slice(0, 4) in count) count[line.slice(0, 4)] += 1;
    lines.push(line);
  };
  return { lines, count, sql: VIEWS, tables: TABLES, haveRepo: all, have, keyed: [], plan, say: (ok, line) => put(`${ok ? 'OK  ' : 'FAIL'}  ${line}`), hold: (line) => put(`HOLD  ${line}`), note: put };
}

/** BigQuery's stand-in: of six asked together the first answers last. */
function slowPlan() {
  const seen = { asked: 0, now: 0, most: 0 };
  const plan = async (sql) => {
    const text = typeof sql === 'string' ? sql : sql.bigquery;
    seen.now += 1;
    seen.most = Math.max(seen.most, seen.now);
    await later(AT_ONCE - (seen.asked++ % AT_ONCE));
    seen.now -= 1;
    if (text.includes("'no answer'") || text.includes('nightly')) throw new Error('no answer within 120 s, asked twice');
    if (text.includes("'refused'")) throw bigQuery(400, 'Syntax error');
    if (text.includes("'not made'") || text.includes('train_inputs')) throw bigQuery(404, NOT_MADE);
  };
  return { seen, plan };
}

// protects: a HOLD or a FAIL lost, or its line under another view's, once the plans run side by side (unit)
test('[2333-6bec1e] everything planned at most six at once gives the lines, their order and the counts of a run one by one', async () => {
  const one = slowPlan();
  const serial = checker(one.plan);
  let planned = 0;
  for (const name of Object.keys(VIEWS)) await dryRunViews([name], null, serial);
  for (const query of QUERIES) planned += (await dryRunQueries([query], serial)).planned;
  assert.equal(one.seen.most, 1);

  const six = slowPlan();
  const side = checker(six.plan);
  assert.deepEqual(await dryRunAll(null, side), { planned, total: QUERIES.length });
  assert.equal(AT_ONCE, 6);
  assert.equal(six.seen.most, AT_ONCE);
  assert.equal(six.seen.asked, one.seen.asked);
  assert.deepEqual(side.lines, serial.lines);
  assert.deepEqual(side.count, serial.count);
  assert.ok(side.count.FAIL >= 1 && side.count.HOLD >= 2 && side.count.WAIT >= 2, JSON.stringify(side.count));
  assert.match(side.lines[0], /^HOLD {2}v_first: /, 'the first view, answered last of its six, is said first');
});

// protects: a check that throws hiding the HOLD and the FAIL beside it, or passing (unit)
test('a check that throws still throws, once every line beside it is said in order', async () => {
  const { seen, plan } = slowPlan();
  const c = checker(plan);
  const query = (name, sql) => ({ file: 'q.mjs', name, sql: async () => sql });
  const thrower = (message) => ({
    get bigquery() {
      throw new Error(message);
    },
  });
  const queries = [query('heldSql', "SELECT 'no answer'"), query('oneSql', thrower('the first throw')), query('brokenSql', "SELECT 'refused'"), query('twoSql', thrower('the second'))];
  await assert.rejects(dryRunQueries(queries, { ...c, changed: new Set(['v_last']) }), /^Error: the first throw$/);
  assert.deepEqual(c.lines, ['HOLD  q.mjs heldSql: BigQuery gave no answer about the SQL: no answer within 120 s, asked twice', 'FAIL  q.mjs brokenSql: Syntax error']);
  assert.equal(seen.now, 0, 'no plan is left in flight');
});
