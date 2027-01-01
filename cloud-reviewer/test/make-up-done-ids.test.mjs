// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { IDS_ENFORCED, journalDoneIds, lintMakeUp } from '../../train/plan-lint.mjs';
import { makeUpOf, planOf } from '../../train/dispatch.mjs';
import { ingestInputs, onceEach, readRoad, STATE_FILE } from '../../train/ingest.mjs';
import { trainInputsSql } from '../../quality/journal.mjs';
import { restTrains } from '../../ci/test/fixtures/rest-trains.mjs';
import { carsAsked, carsSaid, issueGh } from '../../ci/test/fixtures/issue-gh.mjs';

const R1 = '2026-11-23T10:00:00Z';
const R2 = '2026-11-23T10:07:00Z';
const TRAIN = [
  '**Kind:** standard',
  '**Version:** 0.5.27.',
  '**State:** draft.',
  '',
  '| # | car | depends on | touches | developer effort | status |',
  '|---|---|---|---|---|---|',
  '| 1 | #9001: one | — | `a.mjs` | high (issue) | ⏳ |',
  '| 2 | #9002: two | — | `b.mjs` | high (issue) | ⏳ |',
  '| 3 | #9003: three | — | `c.mjs` | high (issue) | ⏳ |',
  '| 4 | #9004: four | — | `d.mjs` | high (issue) | ⏳ |',
].join('\n');
const LISTED = '## What\n\nA car.\n\n### Done when\n\n- [ ] [9004-a3f9c2] one\n- [ ] [9004-b4e0d3] two · no test: the queue holds it';

/** Facts as makeUpOf gives them; `doneIds` the journal's rows, or left out. @param {Record<string, any>} [over] */
function factsOf(over = {}) {
  const plan = planOf(TRAIN, 1900);
  const car = (/** @type {number} */ c) => ({ title: `car ${c}`, body: c === 9004 ? LISTED : '', bodyRevision: R1, open: true, effort: 'high', size: { lines: 50 }, refused: [], labels: ['P2', 'rational-trains'], milestone: 'M', onBoard: true, status: 'Todo' });
  return {
    train: 1900,
    head: { state: 'draft', stateWord: 'draft', kind: 'standard', version: '0.5.27', shortName: 'Done', manual: 'none' },
    whatsNew: { found: true, text: 'x' },
    lanes: 3,
    milestone: 'M',
    plan,
    subIssues: plan.order.map((number) => ({ number, open: true })),
    cars: Object.fromEntries(plan.order.map((c) => [c, car(c)])),
    vehicles: [],
    prs: [],
    check: { head: 'c0ffee00', stale: [], unplaced: [], version: { main: '0.5.26' } },
    files: [],
    ...over,
  };
}

/** @param {string} car @param {Record<string, string>} values */
const rowsOf = (car, values) => Object.entries(values).map(([k, value]) => ({ input: `car:${car}:${k}`, value }));
const ROWS = [
  ...rowsOf('9001', { done_ids: '2', 'done:9001-a3f9c2': 'test', 'done:9001-b4e0d3': 'no test: the queue holds it', done_revision: R1 }),
  ...rowsOf('9002', { done_ids: 'refused: [9002-a3f9c2] is on two items', done_revision: R1 }),
  ...rowsOf('9003', { done_ids: 'none', done_revision: R1 }),
];
/** @param {any} r */
const idItems = (r) => r.sections.find((/** @type {any} */ s) => s.name === 'Done-when IDs').items.map((/** @type {any} */ i) => `${i.level} ${i.text}`);

// protects: each car's item from the journal's rows alone, warn-only while IDS_ENFORCED is null
test('#1509 the lint reads the Done-when IDs from the journal: a count, a refusal, none, and a car not ingested since its edit', () => {
  assert.equal(IDS_ENFORCED, null);
  const r = lintMakeUp(factsOf({ doneIds: ROWS }), { board: true });
  assert.deepEqual(idItems(r), [
    'ok #9001: 2 Done-when IDs (1 with no test)',
    'warn #9002: its Done-when list: [9002-a3f9c2] is on two items',
    'warn #9003: no Done-when IDs: give each item [9003-<key>] from `done-ids.mjs --new 9003` (train-groom, step 1)',
    'warn #9004: its Done-when list not ingested since its last edit (2026-11-23T10:00:00Z): the station\'s next tick reads it',
  ]);
  assert.equal(r.ready, true, 'no ❌ while IDS_ENFORCED is null');
  const edited = factsOf({ doneIds: ROWS });
  edited.cars[9001].bodyRevision = R2;
  assert.match(idItems(lintMakeUp(edited, { board: true }))[0], /^warn #9001: its Done-when list not ingested since its last edit \(2026-11-23T10:07:00Z\)/);

  const enforced = lintMakeUp(factsOf({ doneIds: ROWS }), { board: true, idsEnforced: '2026-11-01', now: new Date('2026-11-23T12:00:00Z') });
  assert.deepEqual(idItems(enforced).map((i) => i.split(' ')[0]), ['ok', 'error', 'error', 'warn']);
  assert.equal(enforced.ready, false);
  assert.deepEqual(idItems(lintMakeUp(factsOf({ doneIds: ROWS }), { board: true, idsEnforced: '2026-12-01', now: new Date('2026-11-23T12:00:00Z') })).map((i) => i.split(' ')[0]), ['ok', 'warn', 'warn', 'warn'], 'before the day: warn');
});

// protects: an unreadable journal is one warning, never an empty pass; a car's body is never read for its IDs
test('#1509 an unreadable journal is one ⚠️; a body with IDs and no rows reads as no IDs; a stand-in with no read gets no item', () => {
  assert.deepEqual(idItems(lintMakeUp(factsOf({ doneIdsUnread: 'query: 503' }), { board: true })), ["warn the journal could not be read (query: 503): no car's Done-when IDs judged"]);
  const bodyOnly = factsOf({ doneIds: rowsOf('9004', { done_revision: R1 }) });
  assert.deepEqual(idItems(lintMakeUp(bodyOnly, { board: true })).at(-1), 'warn #9004: no Done-when IDs: give each item [9004-<key>] from `done-ids.mjs --new 9004` (train-groom, step 1)');
  assert.deepEqual(idItems(lintMakeUp(factsOf(), { board: true })), []);
});

// protects: the lint's journal read, the rows ingest writes and nothing else
test('#1509 journalDoneIds asks the newest rows of the train and keeps the car:*:done* ones', async () => {
  /** @type {any[]} */
  const asked = [];
  const rows = [...ROWS, { input: 'car:9001:developer_effort', value: 'high' }, { input: 'go', value: 'x' }].map((r) => ({ train_issue: 1900, said_at: R1, ...r }));
  const got = await journalDoneIds(1900, { token: () => 't', queryImpl: async (sql, o) => (asked.push([sql, o]), rows) });
  assert.deepEqual(asked, [[trainInputsSql([1900]), { token: 't', from: 'write' }]]);
  assert.deepEqual(got, { doneIds: ROWS });
  assert.deepEqual(await journalDoneIds(1900, { token: () => 't', queryImpl: async () => Promise.reject(new Error('Access Denied\nmore')) }), { doneIdsUnread: 'Access Denied' });
});

// protects: G10, a reworded item that keeps its IDs clears the warning once ingested, by its revision alone
test('#1509 a reworded car keeps its IDs: re-ingested, its revision alone is written, and the warning clears', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'done-ids-g10-')), STATE_FILE);
  /** @type {{ train_issue: number, input: string, value: string, said_at: string }[]} */
  const journal = [];
  const stubs = { board: 'PVT_test', token: () => 't', trainImpl: () => /** @type {any} */ ({ body: '', subIssues: [] }), closeOutsImpl: () => new Map(), commentsImpl: () => [], mainImpl: () => '', prsImpl: () => new Map() };
  const ingest = async (/** @type {string} */ body, /** @type {string} */ updatedAt, /** @type {string} */ at) => {
    const gh = (/** @type {string[]} */ args) => {
      const q = args.find((a) => a.startsWith('query=')) ?? '';
      if (carsAsked(q)) return carsSaid([{ number: 9004, state: 'OPEN', body, updatedAt }]);
      // #2216: readAll over REST.
      return restTrains({ board: [{ number: 1900, title: 'Autopilot train: #1900', body: TRAIN, state: 'OPEN', projectItems: { nodes: [] }, subIssues: { nodes: [] } }] })(args) ?? '{}';
    };
    const write = async (/** @type {any[]} */ rows) => void journal.push(...rows);
    return (await ingestInputs({ read: () => readRoad({ gh: onceEach(gh), ...stubs }), file, write, latest: async () => [], now: () => new Date(at) })).written.filter((v) => v.input.includes(':done'));
  };
  const newest = async () => [...new Map(journal.map((r) => [r.input, r])).values()];
  const lint = async (/** @type {string} */ updatedAt) => {
    const f = factsOf(await journalDoneIds(1900, { token: () => 't', queryImpl: newest }));
    f.cars[9004].bodyRevision = updatedAt;
    return idItems(lintMakeUp(f, { board: true })).find((i) => i.includes('#9004'));
  };

  await ingest(LISTED, R1, '2026-11-23T10:01:00Z');
  assert.equal(await lint(R1), 'ok #9004: 2 Done-when IDs (1 with no test)');
  const reworded = LISTED.replace('] one', '] the first item, reworded');
  assert.match(String(await lint(R2)), /^warn #9004: its Done-when list not ingested since its last edit/, 'edited after the last tick');
  assert.deepEqual(await ingest(reworded, R2, '2026-11-23T10:08:00Z'), [{ train: 1900, input: 'car:9004:done_revision', value: R2 }]);
  assert.equal(await lint(R2), 'ok #9004: 2 Done-when IDs (1 with no test)');
});

// protects: makeUpOf hands the lint each car's body revision, GitHub's updatedAt, beside the fields it read
test('#1509 makeUpOf reads each car\'s updatedAt in the same query as its fields', () => {
  /** @type {string[]} */
  const queries = [];
  const carNode = (/** @type {number} */ n) => ({ number: n, title: `car ${n}`, state: 'OPEN', body: '**Developer effort:** high', updatedAt: R2, milestone: { title: 'M' }, labels: { nodes: [{ name: 'P2' }] }, projectItems: { nodes: [] } });
  const order = planOf(TRAIN).order;
  const gh = (/** @type {string[]} */ args) => {
    const q = (args.find((a) => a.startsWith('query=')) ?? '').slice(6);
    queries.push(q);
    if (args[0] === 'pr') return '[]';
    // #2216: readAll over REST, an empty board.
    const rest = restTrains({ items: order.map(carNode) })(args) ?? issueGh(args, (n) => (n === 1900 ? { number: 1900, title: 'Autopilot train: Done', body: TRAIN, milestone: { title: 'M' }, subIssues: { nodes: order.map(carNode) } } : null));
    if (rest != null) return rest;
    throw new Error(`unexpected gh ${args.join(' ').slice(0, 120)}`);
  };
  const repo = { head: () => 'f'.repeat(40), files: () => ['a.mjs'], resolve: () => 'e'.repeat(40), behind: () => 0, dateOf: () => null, changes: () => [], recent: () => [], version: () => '0.5.26.0' };
  const f = makeUpOf(1900, { gh, repo, read: undefined });
  assert.deepEqual(order.map((c) => f.cars[c].bodyRevision), [R2, R2, R2, R2]);
  assert.match(String(queries.find((q) => q.includes('subIssues('))), /issue\(number: 1900\) \{ .*subIssues\(first: 100\) \{ nodes \{ number title state body updatedAt /);
});
