import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { costRow, FIELDS, holdsSession, projectFields, savedSession, SESSION_TOKEN_COLUMNS } from '../../quality/project-fields.mjs';
import { LATE_COLUMNS } from '../../quality/record.mjs';
import { RATES, sessionUsage } from '../../quality/sessions.mjs';
import { declaredType, ensureTables, tableSchema } from '../../quality/sqlite-schema.mjs';
import { openDatabase } from '../../lib/sqlite.mjs';
import { PENDING_COLUMNS } from '../../quality/check-views/unchanged.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { OLD_WORKTREE_PREFIX } from '../../lib/product.mjs';

// Their transcripts are the first product's, whose prefix its product declares (the 0.8.0 update pins it, #1973).
process.env.RT_WORKTREE_PREFIX = OLD_WORKTREE_PREFIX;

const made = [];
after(() => made.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const scratch = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'car-tokens-'));
  made.push(dir);
  return dir;
};

const CWD = `/home/dev/solution/${OLD_WORKTREE_PREFIX}802`;
const line = (id, { input = 0, w5 = 0, w1 = 0, read = 0, output }) =>
  JSON.stringify({ type: 'assistant', cwd: CWD, requestId: id, timestamp: '2026-11-09T10:00:00Z', message: { model: 'claude-opus-5-5', usage: { input_tokens: input, cache_read_input_tokens: read, output_tokens: output, cache_creation: { ephemeral_5m_input_tokens: w5, ephemeral_1h_input_tokens: w1 } } } });
const R1 = { input: 5, w5: 200, read: 1000 };
const R2 = { input: 3, w1: 100, read: 500 };

// protects: a streamed request counted at its first chunk's output, or twice when two transcript files hold it
test('#802 a request streamed over several lines and files is counted once, at its final usage, and priced once', async () => {
  const root = scratch();
  fs.mkdirSync(path.join(root, 'p'));
  fs.writeFileSync(path.join(root, 'p', 'a.jsonl'), [line('req1', { ...R1, output: 10 }), line('req1', { ...R1, output: 250 }), line('req2', { ...R2, output: 40 })].join('\n'));
  fs.writeFileSync(path.join(root, 'p', 'b.jsonl'), [line('req1', { ...R1, output: 120 }), line('req2', { ...R2, output: 60 }), line('req3', { input: 1, output: 7 })].join('\n'));
  const usage = (await sessionUsage({ deployment: null, root, cacheFile: path.join(root, 'cache.json'), describe: () => null })).get(802);
  assert.deepEqual([usage.requests, usage.tokens, usage.unpriced], [3, [9, 200, 100, 1500, 317], 0]);
  const card = RATES.models['claude-opus-5-5'];
  const want = (9 * card.input + 200 * card.cache_write['5m'] + 100 * card.cache_write['1h'] + 1500 * card.cache_read + 317 * card.output) / 1e6;
  assert.equal(usage.costUsd.toFixed(9), want.toFixed(9));
  const again = (await sessionUsage({ deployment: null, root, cacheFile: path.join(root, 'cache.json'), describe: () => null })).get(802);
  assert.deepEqual(again.tokens, usage.tokens, 'read from the cache, the same');
});

const SESSION = { requests: 3, costUsd: 0.25, unpriced: 0, unmapped: 0, tokens: [9, 200, 100, 1500, 317] };
const TOKENS = { session_input_tokens: 9, session_cache_write_tokens: 300, session_cache_read_tokens: 1500, session_output_tokens: 317 };
const ZEROS = Object.fromEntries(SESSION_TOKEN_COLUMNS.map((c) => [c, 0]));
const NULLS = Object.fromEntries(SESSION_TOKEN_COLUMNS.map((c) => [c, null]));
const pick = (row) => Object.fromEntries(SESSION_TOKEN_COLUMNS.map((c) => [c, row[c]]));

// protects: a car's tokens missing from its row, written on an older PR as well, or 0 where the session is unknown
test('#802 the cost row: the session tokens on the newest PR, 0 on the others, empty when unknown or unmapped', () => {
  const row = costRow({ pr: 860, car: { car_issue: 802 }, session: SESSION, recordedAt: '2026-11-09T12:00:00.000Z' });
  assert.deepEqual([pick(row), row.session_cost_usd], [TOKENS, '0.250']);
  assert.deepEqual(pick(costRow({ pr: 858, car: { car_issue: 802 }, session: SESSION, newest: false })), ZEROS);
  assert.deepEqual(pick(costRow({ pr: 860, car: { car_issue: 802 }, session: null })), NULLS);
  assert.deepEqual(pick(costRow({ pr: 860, car: { car_issue: 802 }, session: { ...SESSION, unmapped: 1 } })), NULLS);
  const unpriced = costRow({ pr: 860, car: { car_issue: 802 }, session: { ...SESSION, unpriced: 1 } });
  assert.deepEqual([pick(unpriced), unpriced.session_cost_usd], [TOKENS, null], 'an unknown model leaves the price unknown, never the tokens');
});

// protects: a row with a 0 cost read as one that carries nothing while its tokens say otherwise
test('#802 what a row carries: tokens count apart from dollars; a saved row reads back as it was written', () => {
  assert.equal(holdsSession({ session_requests: 0, session_cost_usd: '0.000', ...ZEROS }), false);
  assert.equal(holdsSession({ session_requests: 0, session_cost_usd: '0.000', ...ZEROS, session_output_tokens: '5' }), true);
  assert.equal(holdsSession({ session_requests: '3', session_cost_usd: null }), true);
  const saved = { ...SESSION, tokens: [9, 300, 0, 1500, 317] };
  assert.deepEqual(savedSession({ session_requests: '3', session_cost_usd: '0.250', ...TOKENS }), saved, 'the cache writes come back as one sum');
  assert.deepEqual(savedSession({ session_requests: '3', session_cost_usd: null, ...TOKENS }), { ...saved, costUsd: 0, unpriced: 1 });
  assert.deepEqual(savedSession({ session_requests: '3', session_cost_usd: '0.250' }), { ...SESSION, tokens: null }, 'a row from before the columns: its tokens unknown');
  assert.equal(savedSession({ session_requests: null, session_cost_usd: null, ...NULLS }), null);
});

const gh = (args) =>
  args[1] === 'view' && args[0] === 'pr'
    ? JSON.stringify({ files: [], headRefName: 'feat/1-x', mergeCommit: null })
    : args[0] === 'project' && args[1] === 'view'
      ? 'P'
      : args[0] === 'project'
        ? JSON.stringify({ fields: Object.keys(FIELDS).map((name, i) => ({ name, id: `F${i}` })) })
        : args[0] === 'issue'
          ? 't'
          : JSON.stringify({ data: { repository: { issue: { url: 'u', projectItems: { nodes: [{ id: 'I', project: { number: 2 } }] } } } } });
const car = { pr: 860, car_issue: 802, train_issue: null, opened_at: '2026-11-09T08:00:00.000Z' };
const readCarImpl = async () => ({ car, events: [], reviews: [{ round: '1', source: 'car-report', cost_usd: '1' }], tests: [] });

/** One refresh of PR 860: `others` the issue's other PRs, `stored` their cost rows, `mine` 860's own stored row. */
async function refresh({ others = [], stored = [], mine = null, sessions = new Map(), recordImpl = null }) {
  const written = [];
  const queryImpl = async (sql) => (sql.includes('.cars_latest`') ? others : sql.includes('pr != 860') ? stored : mine ? [mine] : []);
  const quiet = process.stderr.write;
  const said = [];
  process.stderr.write = (s) => (said.push(String(s)), true);
  try {
    const r = await projectFields(860, { post: true, gh, readCarImpl, queryImpl, sessionsImpl: async () => sessions, recordImpl: recordImpl ?? (async (t) => (written.push(...t.car_costs), { ok: true })), token: 't', startImpl: async () => null });
    assert.equal(r.ok, true, said.join(''));
    return { written, said };
  } finally {
    process.stderr.write = quiet;
  }
}

// protects: tokens recorded once lost when the transcript is cleaned up, its price unknown included
test('#802 a refresh after the transcript is gone keeps the saved tokens, with or without a known price', async () => {
  const first = await refresh({ sessions: new Map([[802, SESSION]]) });
  assert.deepEqual(pick(first.written[0]), TOKENS);
  const later = await refresh({ mine: first.written[0] });
  assert.deepEqual([pick(later.written[0]), later.written[0].session_cost_usd, later.written[0].session_requests], [TOKENS, '0.250', 3]);
  const unpriced = await refresh({ mine: { ...first.written[0], session_cost_usd: null } });
  assert.deepEqual([pick(unpriced.written[0]), unpriced.written[0].session_cost_usd], [TOKENS, null]);
});

// protects: a newer PR with no transcript zeroing the older PR that carried the session, so the car's session vanishes
test('#802 a newer PR without a transcript takes the session the older PR carried, before that PR is zeroed', async () => {
  const older = { pr: '858', car_issue: '802', review_cost_usd: '2.000', test_cost_usd: '1.000', session_requests: '3', session_cost_usd: '0.250', api_price_usd: '3.250', human_hours: '4', ...TOKENS };
  const { written } = await refresh({ others: [{ pr: '858', opened_at: '1791360000' }], stored: [older] });
  assert.deepEqual(written.map((w) => [w.pr, w.session_requests, w.session_cost_usd, pick(w)]), [
    [860, 3, '0.250', TOKENS],
    [858, 0, '0.000', ZEROS],
  ]);
});

// protects: an older PR whose dollars are 0 but whose tokens are not left carrying them, or one rewritten for nothing
test('#802 which older rows are zeroed: tokens are checked apart from dollars; a column the table lacks asks for nothing', async () => {
  const zero = { car_issue: '802', review_cost_usd: '1.000', test_cost_usd: '0.000', session_requests: '0', session_cost_usd: '0.000', api_price_usd: '1.000', human_hours: '1' };
  const stored = [
    { ...zero, pr: '851', ...ZEROS },
    { ...zero, pr: '852', ...ZEROS, session_output_tokens: '5' },
    { ...zero, pr: '853' },
    { ...zero, pr: '854', ...NULLS },
  ];
  const others = stored.map((s) => ({ pr: s.pr, opened_at: '1791360000' }));
  const { written } = await refresh({ others, stored, sessions: new Map([[802, SESSION]]) });
  assert.deepEqual(written.map((w) => w.pr), [860, 852, 854]);
  assert.ok(written.slice(1).every((w) => JSON.stringify(pick(w)) === JSON.stringify(ZEROS)));
});

// protects: a car's cost row lost on a journal whose car_costs has no token columns yet (before setup.sh --tables)
test('#802 a car_costs table without the token columns: the rows go again without them, said once', async () => {
  const calls = [];
  const recordImpl = async (t) => {
    calls.push(t.car_costs.map((r) => SESSION_TOKEN_COLUMNS.some((c) => c in r)));
    const late = SESSION_TOKEN_COLUMNS.find((c) => c in t.car_costs[0]);
    return late ? { ok: false, error: `car_costs: insert refused: no such field: ${late}.`, written: {} } : { ok: true, written: { car_costs: t.car_costs.length } };
  };
  const { said } = await refresh({ sessions: new Map([[802, SESSION]]), recordImpl });
  assert.deepEqual(calls, [[true], [true], [true], [true], [false]]);
  assert.deepEqual(said.filter((s) => /car_costs has no/.test(s)), [
    "== quality data: car_costs has no session_input_tokens, session_cache_write_tokens, session_cache_read_tokens, session_output_tokens yet (bash rational-trains/quality/setup.sh --tables adds them): PR #860's costs went without them\n",
  ]);
});

// protects: a column the writer sends that setup.sh, the late paths, check-views or the types do not know
test('#802 the four columns: in the schema, late until setup.sh --tables, pending for check-views, typed', () => {
  assert.deepEqual([...SESSION_TOKEN_COLUMNS], ['session_input_tokens', 'session_cache_write_tokens', 'session_cache_read_tokens', 'session_output_tokens']);
  assert.deepEqual([...LATE_COLUMNS.car_costs], [...SESSION_TOKEN_COLUMNS, 'test_author_cost_usd']);
  for (const name of SESSION_TOKEN_COLUMNS) assert.deepEqual(tableSchema('car_costs').filter((f) => f.name === name).map((f) => [f.type, f.mode]), [['INTEGER', 'NULLABLE']], name);
  assert.deepEqual(PENDING_COLUMNS.filter((e) => e.by === '#802').map((e) => [[...e.columns], e.tables]), [[[...SESSION_TOKEN_COLUMNS], ['car_costs']]]);
  const types = fs.readFileSync(path.join(systemRoot(), 'types/journal.generated.d.ts'), 'utf8');
  for (const name of SESSION_TOKEN_COLUMNS) assert.match(types, new RegExp(`${name}\\?: IntegerCell \\| null;`));
});

// protects: the normal schema step leaving an existing car_costs without the columns, in either store
test('#802 the schema step adds them to an existing car_costs: setup.sh updates its schema, SQLite alters the table', () => {
  assert.match(fs.readFileSync(path.join(systemRoot(), 'quality/setup.sh'), 'utf8'), /^table car_costs recorded_at pr "/m);
  const db = openDatabase(':memory:');
  try {
    const before = tableSchema('car_costs').filter((f) => !SESSION_TOKEN_COLUMNS.includes(f.name));
    db.exec(`CREATE TABLE car_costs (${before.map((f) => `"${f.name}" ${declaredType(f)}`).join(', ')})`);
    const { added } = ensureTables(db);
    assert.deepEqual(added.filter((a) => a.startsWith('car_costs.')), SESSION_TOKEN_COLUMNS.map((c) => `car_costs.${c}`));
  } finally {
    db.close();
  }
});
