import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { REPO } from '../../lib/test-names.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { trainInputRow, trainStateRow } from '../../quality/journal.mjs';
import { sqlTokens } from '../../quality/sqlite-views.mjs';
import { journalStateOf, retireStep } from '../../train/tick-reads.mjs';

// GoogleSQL identifiers must quote reserved words, including aliases. Keep this local test offline:
// https://cloud.google.com/bigquery/docs/reference/standard-sql/lexical#reserved_keywords
const RESERVED = new Set(`ALL AND ANY ARRAY AS ASC ASSERT_ROWS_MODIFIED AT BETWEEN BY CASE CAST COLLATE
CONTAINS CREATE CROSS CUBE CURRENT DEFAULT DEFINE DESC DISTINCT ELSE END ENUM ESCAPE EXCEPT EXCLUDE
EXISTS EXTRACT FALSE FETCH FOLLOWING FOR FROM FULL GRAPH_TABLE GROUP GROUPING GROUPS HASH HAVING IF
IGNORE IN INNER INTERSECT INTERVAL INTO IS JOIN LATERAL LEFT LIKE LIMIT LOOKUP MERGE NATURAL NEW NO
NOT NULL NULLS OF ON OR ORDER OUTER OVER PARTITION PRECEDING PROTO QUALIFY RANGE RECURSIVE RESPECT
RIGHT ROLLUP ROWS SELECT SET SOME STRUCT TABLESAMPLE THEN TO TREAT TRUE UNBOUNDED UNION UNNEST USING
WHEN WHERE WINDOW WITH WITHIN`.split(/\s+/));

/** Only explicit aliases in this SELECT/UNION query; quoted names and strings are separate tokens. */
function reservedAliases(sql) {
  const tokens = sqlTokens(sql);
  const found = [];
  for (let i = 0; i < tokens.length; i += 1) {
    if (tokens[i].kw !== 'AS') continue;
    const alias = tokens[i += 1];
    if (RESERVED.has(alias?.kw)) found.push(alias.text);
  }
  return found;
}

const NOW = new Date('2026-12-08T12:00:00Z');
const at = (hour) => `2026-12-08T${hour}:00:00Z`;
const TRAINS = [1985, 1986, 1987, 1988, 1990];

function beats(t) {
  const beatDir = fs.mkdtempSync(path.join(os.tmpdir(), 'heartbeat-bigquery-2206-'));
  t.after(() => fs.rmSync(beatDir, { recursive: true, force: true }));
  for (const train of TRAINS) fs.writeFileSync(path.join(beatDir, `heartbeat-${train}.json`), JSON.stringify({ train, at: at('10'), line: 'in progress: #27' }));
  return { beatDir };
}

test('[2206-bcb33d] journalStates emits no unquoted GoogleSQL reserved alias in either UNION branch', (t) => {
  // Prove the guard rejects all reserved aliases, including mixed case, while allowing quoting.
  for (const word of RESERVED) {
    assert.deepEqual(reservedAliases(`SELECT state_at AS ${word.toLowerCase()} FROM t`), [word.toLowerCase()]);
    assert.deepEqual(reservedAliases(`SELECT state_at AS \`${word}\` FROM t`), []);
  }
  assert.deepEqual(reservedAliases("SELECT 'AS at' AS kind, state_at AS moved_at /* AS at */ FROM t -- AS at"), []);
  assert.deepEqual(reservedAliases('SELECT state_at aS At FROM t'), ['At']);
  assert.deepEqual(reservedAliases('SELECT state_at AS moved_at FROM t UNION ALL SELECT said_at AS at FROM u'), ['at']);

  const asked = [];
  const stateOf = journalStateOf(beats(t), { read: (sql) => (asked.push(sql), []) });
  assert.equal(stateOf(1985), null);
  assert.equal(asked.length, 1);
  assert.deepEqual(reservedAliases(asked[0]), [], `BigQuery refuses the heartbeat state query:\n${asked[0]}`);
});

for (const dialect of ['SQLite', 'GoogleSQL alias rules with SQLite execution']) {
  test(`[2206-add056] heartbeat retirement reads the state query under ${dialect}`, (t) => {
    const c = beats(t);
    const move = (train, state) => ({ ...trainStateRow({ train, state, source: 'fixture', recordedAt: at('10') }), repo: REPO });
    const line = (train, value, hour) => ({ ...trainInputRow({ train, input: 'state_line', value, saidAt: at(hour) }), repo: REPO });
    const journal = fixtureJournal({ rows: {
      trains: [move(1985, 'closed'), move(1986, 'running'), move(1987, 'running'), move(1988, 'arrived')],
      train_inputs: [
        line(1985, 'running', '09'),
        line(1986, 'arrived', '11'),
        line(1986, 'running', '09'), // Deliberately last: the newest line must win, not the last row.
        line(1987, 'arrived', '09'),
        line(1988, 'running', '11'),
      ],
    } });
    t.after(() => journal.close());
    const asked = [];
    const read = (sql) => {
      asked.push(sql);
      if (dialect !== 'SQLite') {
        const aliases = reservedAliases(sql);
        if (aliases.length) throw new Error(`query: 400 Syntax error: Unexpected keyword ${aliases[0].toUpperCase()}`);
      }
      // Execute the emitted query, so result keys follow its aliases rather than hand-written rows.
      return journal.query(sql);
    };
    const stateOf = journalStateOf(c, { read });
    const steps = retireStep(c, { dry: false, now: NOW, stateOf });
    assert.deepEqual(fs.readdirSync(c.beatDir).sort(), [
      'heartbeat-1985.done.json', 'heartbeat-1986.done.json', 'heartbeat-1987.json', 'heartbeat-1988.json', 'heartbeat-1990.json',
    ], steps.join('\n'));
    assert.deepEqual(TRAINS.map(stateOf), ['closed', 'arrived', 'running', 'running', null], 'both timestamps still reconcile newer and older State lines after an alias change');
    assert.equal(asked.length, 1, 'one journal read covers every beat');
    assert.match(steps.join('\n'), /RETIRED heartbeat-1985\.json/);
    assert.match(steps.join('\n'), /RETIRED heartbeat-1986\.json/);
    assert.doesNotMatch(steps.join('\n'), /state could not be read/);
  });
}
