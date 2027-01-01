// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { bodyReaders } from '../../lib/body-readers.mjs';
import { ID_OF, trainInputRow, writersColumns } from '../../quality/journal.mjs';
import { agreeLines, checkInputs, ingestInputs, ingestLine, inputsLine, latestSql, onceEach, readRoad, roadOf, STATE_FILE, valuesOf } from '../../train/ingest.mjs';
import { config, kickEnv } from '../../train/dispatch.mjs';
import { carsDone, readInputs } from '../../train/signal.mjs';
import { lintMakeUp } from '../../train/plan-lint.mjs';
import { planOrder, planRoster, readManual } from '../../quality/project-fields.mjs';
import { readJournal, readTailJournal } from '../../train/render.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { restTrains } from './fixtures/rest-trains.mjs';
import { carsAsked, carsSaid } from './fixtures/issue-gh.mjs';

const root = productRoot();
const AT = '2026-10-30T12:00:00.000Z';
const LATER = '2026-10-30T12:20:00.000Z';
const BOARD = 'PVT_test';
const tmp = (/** @type {string} */ name) => fs.mkdtempSync(path.join(os.tmpdir(), `ingest-1858-${name}-`));

/** A train's body: its head lines and its go, `ticks` one per box. @param {{ ticks: boolean[], weekly?: string, state?: string }} o */
const body = ({ ticks, weekly, state = 'draft' }) =>
  [
    '**Kind:** standard',
    weekly ? `**Weekly window:** ${weekly}` : '',
    '**Version:** 0.5.90.',
    `**State:** ${state}.`,
    '',
    "## Before the start: the owner's go",
    '',
    ...ticks.map((t, i) => `- [${t ? 'x' : ' '}] **Box ${i + 1}** as below.`),
    '',
    '## Goal',
    '',
    '- [ ] not a go box',
  ].join('\n');

/**
 * GitHub as readAll and readTails ask it: `trains` on the board, each with its `tails` (number, open, body).
 * @param {{ number: number, body: string, tails?: { number: number, open: boolean, body: string, updatedAt?: string }[] }[]} trains
 */
function github(trains) {
  /** @type {string[]} */
  const asked = [];
  const gh = (/** @type {string[]} */ args) => {
    const q = args.find((a) => a.startsWith('query=')) ?? '';
    const tails = carsAsked(q) && /issue\(number: (\d+)\)/.exec(q);
    if (tails) {
      asked.push(`tails ${tails[1]}`);
      const t = trains.find((x) => x.number === Number(tails[1]));
      return carsSaid((t?.tails ?? []).map((s) => ({ number: s.number, state: s.open ? 'OPEN' : 'CLOSED', body: s.body, updatedAt: s.updatedAt ?? null })));
    }
    // #2216, #2311: readAll's reads, said once as the board's vehicles; any other call as before.
    const board = trains.map((t) => ({ number: t.number, title: `Autopilot train: #${t.number}`, body: t.body, state: 'OPEN', projectItems: { nodes: [] }, subIssues: { nodes: [] } }));
    const rest = restTrains({ board })(args);
    if (rest == null || args.some((a) => String(a).includes('... on ProjectV2 { items('))) asked.push('trains');
    return rest ?? '{}';
  };
  return { gh, asked };
}

function journal() {
  /** @type {Record<string, any>[][]} */
  const writes = [];
  /** @type {Error | null} */
  let fail = null;
  return {
    writes,
    failNext: (/** @type {Error} */ e) => (fail = e),
    write: async (/** @type {Record<string, any>[]} */ rows) => {
      if (fail) {
        const e = fail;
        fail = null;
        throw e;
      }
      writes.push(rows);
    },
  };
}

const CAR = '## What\n\nA car, with no Blocks line.';
const TAIL = '## What\n\nApply the migration by hand.\n\n**Blocks:** next train';

test('#1858 a tick writes a row only for an input that changed, over two bodies', async () => {
  const file = path.join(tmp('two'), STATE_FILE);
  const j = journal();
  const one = github([{ number: 1900, body: body({ ticks: [true, false] }), tails: [{ number: 9001, open: true, body: TAIL }, { number: 9002, open: true, body: CAR }] }]);
  const tick = (/** @type {ReturnType<typeof github>} */ g, /** @type {string} */ at) => ingestInputs({ read: () => readInputs({ gh: g.gh, board: BOARD, pick: roadOf }), file, write: j.write, latest: async () => [], now: () => new Date(at) });

  const first = await tick(one, AT);
  assert.deepEqual(first.written, [
    { train: 1900, input: 'go', value: 'x-' },
    { train: 1900, input: 'weekly_window', value: 'default' },
    { train: 1900, input: 'state_line', value: 'draft' },
    { train: 1900, input: 'go:Box 1', value: 'ticked' },
    { train: 1900, input: 'go:Box 2', value: 'unticked' },
    { train: 1900, input: 'blocks:9001', value: 'next train' },
  ]);
  assert.deepEqual(j.writes[0][0], { event_id: '1900:go:x-', train_issue: 1900, input: 'go', value: 'x-', said_at: AT });
  assert.deepEqual(one.asked, ['trains', 'tails 1900']);

  assert.deepEqual((await tick(one, LATER)).written, [], 'the same body: no row');
  assert.equal(j.writes.length, 1);

  const two = github([{ number: 1900, body: body({ ticks: [true, true], weekly: 'ignored' }), tails: [{ number: 9001, open: false, body: TAIL }, { number: 9002, open: true, body: `${CAR}\n\n**Blocks:** next train` }] }]);
  assert.deepEqual((await tick(two, LATER)).written, [
    { train: 1900, input: 'go', value: 'xx' },
    { train: 1900, input: 'weekly_window', value: 'ignored' },
    { train: 1900, input: 'go:Box 2', value: 'ticked' },
    { train: 1900, input: 'blocks:9001', value: 'closed' },
    { train: 1900, input: 'blocks:9002', value: 'next train' },
  ]);
  assert.deepEqual(
    j.writes[1].map((r) => [r.event_id, r.said_at]),
    [
      ['1900:go:xx', LATER],
      ['1900:weekly_window:ignored', LATER],
      ['1900:go:Box 2:ticked', LATER],
      ['1900:blocks:9001:closed', LATER],
      ['1900:blocks:9002:next train', LATER],
    ],
  );

  const left = github([{ number: 1900, body: body({ ticks: [true, true], weekly: 'ignored' }), tails: [{ number: 9001, open: false, body: TAIL }] }]);
  assert.deepEqual((await tick(left, LATER)).written, [{ train: 1900, input: 'blocks:9002', value: 'none' }]);
  assert.deepEqual((await tick(left, LATER)).written, []);
});

test('#1858 an ingest that fails is a line, and the next tick writes again', async () => {
  const file = path.join(tmp('fail'), STATE_FILE);
  const j = journal();
  const inputs = [{ train: 1900, go: [{ name: 'Box 1', ticked: true }], weekly: 'default', tails: [] }];
  const o = { read: () => inputs, file, write: j.write, latest: async () => [], now: () => new Date(AT) };

  j.failNext(new Error('train_inputs: 404 {"error":{"message":"Not found: Table p:d.train_inputs"}}'));
  assert.equal(await inputsLine(o), 'inputs: nothing written (train_inputs is not there yet: bash rational-trains/quality/setup.sh --tables makes it); the tick goes on');
  assert.equal(fs.existsSync(file), false, 'nothing remembered');
  assert.equal(await inputsLine(o), 'inputs: 3 written (#1900 go x, #1900 weekly_window default, #1900 go:Box 1 ticked)');
  assert.equal(await inputsLine(o), null);
  assert.equal(await inputsLine({ ...o, read: () => { throw new Error('gh: HTTP 502'); } }), 'inputs: nothing written (gh: HTTP 502); the tick goes on');

  const blocked = path.join(tmp('blocked'), 'a-file');
  fs.writeFileSync(blocked, '');
  const unsaved = await inputsLine({ ...o, file: path.join(blocked, STATE_FILE) });
  assert.match(unsaved ?? '', /^inputs: 3 written \(#1900 go x, #1900 weekly_window default, #1900 go:Box 1 ticked\); inputs: \S+ was not saved \(.+\), so the next tick may write the same values again$/);

  const many = [{ train: 1900, go: null, weekly: 'default', tails: Array.from({ length: 9 }, (_, i) => ({ issue: 9000 + i, open: true, blocks: true })) }];
  assert.match((await inputsLine({ ...o, file: path.join(tmp('many'), STATE_FILE), read: () => many })) ?? '', /^inputs: 11 written \(#1900 go no section, .*#1900 blocks:9005 next train, and 3 more\)$/);

  const on = { RT_QUALITY_OFF: '0' };
  assert.equal(await ingestLine({ env: on, inbox: async () => 'inbox: 1 appended', inputs: async () => 'inputs: 1 written (#1900 go x)' }), 'inbox: 1 appended; inputs: 1 written (#1900 go x)');
  assert.equal(await ingestLine({ env: on, inbox: async () => null, inputs: async () => null }), null);
  assert.equal(await ingestLine({ inbox: async () => null, inputs: async () => assert.fail('a test reads no GitHub') }), null, 'the journal off: no read');
});

test('#2061 a lost state file is seeded from the newest rows, and a cleared line is still written none', async () => {
  const dir = tmp('lost');
  const file = path.join(dir, STATE_FILE);
  const j = journal();
  /** @type {number[][]} */
  const asked = [];
  const rows = [
    { train_issue: '1900', input: 'go', value: 'x', said_at: AT },
    { train_issue: '1900', input: 'weekly_window', value: 'default', said_at: AT },
    { train_issue: '1900', input: 'go:Box 1', value: 'ticked', said_at: AT },
    { train_issue: '1900', input: 'blocks:9001', value: 'next train', said_at: AT },
    { train_issue: '1900', input: 'blocks:9002', value: 'next train', said_at: AT },
    { train_issue: '1900', input: 'car:9001:developer_effort', value: 'high', said_at: AT },
  ];
  const latest = async (/** @type {number[]} */ trains) => (asked.push(trains), rows);
  const inputs = [{ train: 1900, go: [{ name: 'Box 1', ticked: true }], weekly: 'default', tails: [{ issue: 9001, open: true, blocks: false }], cars: [{ issue: 9001, lines: {} }] }];
  const o = { read: () => inputs, file, write: j.write, latest, now: () => new Date(LATER) };

  const none = [
    { train: 1900, input: 'blocks:9001', value: 'none' },
    { train: 1900, input: 'blocks:9002', value: 'none' },
    { train: 1900, input: 'car:9001:developer_effort', value: 'none' },
  ];
  assert.deepEqual((await ingestInputs(o)).written, none);
  assert.deepEqual(asked, [[1900]]);
  assert.deepEqual((await ingestInputs(o)).written, [], 'the file kept: no rows read, nothing written');
  assert.equal(asked.length, 1);

  fs.writeFileSync(file, 'not json');
  assert.deepEqual((await ingestInputs(o)).written, none, 'a broken file is seeded the same way');

  fs.rmSync(file);
  const refused = await inputsLine({ ...o, latest: async () => Promise.reject(new Error('Access Denied')) });
  assert.equal(refused, 'inputs: nothing written (Access Denied); the tick goes on');
  assert.equal(fs.existsSync(file), false, 'nothing remembered');
});

/** A car's body with its effort line and these Done-when items. @param {string[]} items */
const doneCar = (...items) => [CAR, '', '**Developer effort:** high', '', '### Done when', '', ...items].join('\n');

// protects: the Done-when rows beside the car lines from the same read (#1509), an item gone written none, nothing else moved
test('#1509 a car\'s Done-when IDs are car:<n>:done rows, and its revision is written with them', async () => {
  const file = path.join(tmp('done'), STATE_FILE);
  const j = journal();
  const [R1, R2, R3] = ['2026-11-23T10:00:00Z', '2026-11-23T10:05:00Z', '2026-11-23T10:09:00Z'];
  const stubs = { board: BOARD, token: () => 't', trainImpl: () => /** @type {any} */ ({ body: '', subIssues: [] }), closeOutsImpl: () => new Map(), commentsImpl: () => [], mainImpl: () => '', prsImpl: () => new Map() };
  const tick = async (/** @type {{ number: number, open: boolean, body: string, updatedAt?: string }[]} */ tails, /** @type {string} */ at) => {
    const g = github([{ number: 1900, body: body({ ticks: [true] }), tails }]);
    const { written } = await ingestInputs({ read: () => readRoad({ gh: onceEach(g.gh), ...stubs }), file, write: j.write, latest: async () => [], now: () => new Date(at) });
    assert.equal(g.asked.filter((a) => a === 'tails 1900').length, 1, 'one read of the sub-issues for the lines and the IDs');
    return written.filter((v) => v.input.startsWith('car:')).map((v) => `${v.input} ${v.value}`);
  };
  const old = { number: 9002, open: true, body: doneCar('- [ ] an item filed before #1509'), updatedAt: R1 };
  const twice = { number: 9003, open: true, body: doneCar('- [ ] [9003-a3f9c2] one', '- [ ] [9003-a3f9c2] again'), updatedAt: R1 };

  assert.deepEqual(await tick([{ number: 9001, open: true, body: doneCar('- [ ] [9001-a3f9c2] one', '- [x] [9001-b4e0d3] two · no test: the queue holds it'), updatedAt: R1 }, old, twice], AT), [
    'car:9001:developer_effort high', 'car:9001:bug_fix no', 'car:9001:done_ids 2', 'car:9001:done:9001-a3f9c2 test', 'car:9001:done:9001-b4e0d3 no test: the queue holds it', `car:9001:done_revision ${R1}`,
    'car:9002:developer_effort high', 'car:9002:bug_fix no', `car:9002:done_revision ${R1}`,
    'car:9003:developer_effort high', 'car:9003:bug_fix no', 'car:9003:done_ids refused: [9003-a3f9c2] is on two items', 'car:9003:done:9003-a3f9c2 test', `car:9003:done_revision ${R1}`,
  ]);
  const kept = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual([kept['1900|car:9002:done_ids'], Object.keys(kept).filter((k) => k.startsWith('1900|car:9002:done:'))], ['none', []], 'no IDs: none, said once a list had some, and no done: rows');

  assert.deepEqual(await tick([{ number: 9001, open: true, body: doneCar('- [ ] [9001-a3f9c2] one, reworded'), updatedAt: R2 }, old, twice], LATER), ['car:9001:done_ids 1', `car:9001:done_revision ${R2}`, 'car:9001:done:9001-b4e0d3 none']);
  assert.deepEqual(await tick([{ number: 9001, open: true, body: doneCar('- [ ] one, its ID gone'), updatedAt: R3 }, old, twice], LATER), ['car:9001:done_ids none', `car:9001:done_revision ${R3}`, 'car:9001:done:9001-a3f9c2 none']);
});

test('#1858 a tick reads the trains on the road and the last one finished', () => {
  const t = (/** @type {number} */ number, /** @type {string} */ state, /** @type {string | null} */ version) => ({ number, state, version });
  const road = roadOf([t(1, 'arrived', '0.5.38'), t(2, 'closed', '0.5.39'), t(3, 'running', '0.5.40'), t(4, 'draft', '0.5.41'), t(5, 'arrived', null), t(6, 'unreadable', null), t(7, 'arrived', '0.5.9')]);
  assert.deepEqual(road.map((x) => x.number), [3, 4, 6, 2]);
  assert.deepEqual(roadOf([]), []);
  const passed = roadOf([t(10, 'arrived', '0.5.39'), t(11, 'ready', '0.5.40'), t(12, 'arrived', '0.5.41'), t(13, 'arrived', '0.5.38')]);
  assert.deepEqual(passed.map((x) => x.number), [11, 10, 12]);
});

test('#1858 the check holds the rows against what the signal reads today', async () => {
  const values = valuesOf([
    { train: 1900, go: [{ name: 'Box 1', ticked: true }, { name: 'Box 2', ticked: true }], weekly: 'ignored', tails: [{ issue: 9001, open: false, blocks: true }, { issue: 9002, open: true, blocks: false }] },
    { train: 1901, go: [{ name: 'Box 1', ticked: false }], weekly: 'default', tails: [] },
  ]);
  const rows = [
    { train_issue: '1900', input: 'go', value: 'xx', said_at: AT },
    { train_issue: '1900', input: 'weekly_window', value: 'ignored', said_at: AT },
    { train_issue: '1900', input: 'blocks:9001', value: 'closed', said_at: LATER },
    { train_issue: '1900', input: 'go:Box 1', value: 'ticked', said_at: AT },
    { train_issue: '1900', input: 'go:Box 2', value: 'ticked', said_at: AT },
    { train_issue: '1901', input: 'go', value: 'x', said_at: AT },
    { train_issue: '1901', input: 'go:Box 1', value: 'unticked', said_at: AT },
    { train_issue: '1901', input: 'go:Box 9', value: 'ticked', said_at: AT },
    { train_issue: '1901', input: 'blocks:9100', value: 'next train', said_at: AT },
  ];
  assert.deepEqual(agreeLines(values, rows), [
    'OK    #1900: go xx, weekly_window ignored, blocks:9001 closed, 2 status lines, as the rows say',
    '!!    #1901 go: the signal reads -, the rows say x (since 2026-10-30T12:00:00.000Z)',
    '!!    #1901 weekly_window: the signal reads default, and no row says so',
    '!!    #1901 go:Box 9: the rows say ticked, and it is no longer a go box the signal reads',
    '!!    #1901 blocks:9100: the rows say next train, and it is no longer a sub-issue the signal reads',
  ]);

  /** @type {string[]} */
  const sql = [];
  const read = () => [{ train: 1900, go: [{ name: 'Box 1', ticked: true }], weekly: 'default', tails: [] }];
  const agree = await checkInputs({ read, token: () => 't', queryImpl: async (s) => (sql.push(s), [{ train_issue: 1900, input: 'go', value: 'x', said_at: AT }, { train_issue: 1900, input: 'weekly_window', value: 'default', said_at: AT }, { train_issue: 1900, input: 'go:Box 1', value: 'ticked', said_at: AT }]) });
  assert.deepEqual(agree, { lines: ['OK    #1900: go x, weekly_window default, 1 status line, as the rows say'], gaps: 0 });
  assert.deepEqual(sql[0], latestSql([1900]));
  assert.match(sql[0].bigquery, /IN UNNEST\(\[1900\]\)[\s\S]*PARTITION BY train_issue, input ORDER BY said_at DESC\) = 1$/);

  assert.deepEqual(await checkInputs({ read, token: () => 't', queryImpl: async () => Promise.reject(new Error('Not found: Table p:d.train_inputs was not found')) }), { lines: ['WAIT  train_inputs is not there yet (bash rational-trains/quality/setup.sh --tables makes it): nothing to check'], gaps: 0 });
  assert.deepEqual(await checkInputs({ read, token: () => 't', queryImpl: async () => Promise.reject(new Error('Access Denied')) }), { lines: ['!!    train_inputs could not be read (Access Denied)'], gaps: 1 });
  assert.deepEqual(await checkInputs({ read: () => { throw new Error('gh: HTTP 502'); } }), { lines: ["!!    the trains' inputs could not be read from GitHub (gh: HTTP 502)"], gaps: 1 });
  assert.deepEqual(await checkInputs({ read: () => [] }), { lines: ['OK    no train on the road: nothing to check'], gaps: 0 });
});

const MOVED = [
  '| # | car | depends on | touches | developer effort | status |',
  '|---|---|---|---|---|---|',
  "| 1 | #847: RTB-1's manifest | — | `a.mjs` | high (issue) | ↪️ moved to #1100 |",
  '| 2 | #1063: the rehearsal P1 | — | `b.mjs` | medium (issue) | ✅ |',
  '| 3 | #1089: a manual step | #1063 | — | low (issue) | ⏳ |',
].join('\n');

// protects: #847, marked moved out of #1069 and detached, kept in its roster, its car count and its make-up lint
test('#1329 a row marked moved out: no roster input, no car counted, no missing sub-issue; the ride facts as before', () => {
  const roster = planRoster(MOVED);
  assert.deepEqual([roster.map((c) => c.car), planOrder(MOVED)], [[1063, 1089], [1063, 1089]]);
  const values = valuesOf([{ train: 1069, roster, subs: [1063, 1089], closed: [1089] }, { train: 961, roster: null, subs: [1005], closed: null }]);
  const of = (/** @type {number} */ train) => values.filter((v) => v.train === train && /^(roster|subs)/.test(v.input)).map((v) => `${v.input} ${v.value}`);
  assert.deepEqual(of(1069), ['roster 1063 1089', 'subs 1063 1089', 'subs_closed 1089']);
  assert.deepEqual(of(961), ['subs 1005'], 'a train read before #1266: no closed state, unknown');
  assert.deepEqual(carsDone({ body: MOVED, cars: [{ number: 1063, open: false }, { number: 1089, open: true }] }), { done: 1, total: 2 });
  const plan = { order: planOrder(MOVED), depends: { 1089: [1063] }, touches: {}, cells: {}, noTouchesCell: [] };
  const facts = { train: 1069, head: { kind: 'standard', state: 'arrived', stateWord: 'arrived', version: '0.6.9', shortName: 'R', manual: 'none' }, whatsNew: { found: true, text: 'x' }, lanes: 1, milestone: null, plan, subIssues: [{ number: 1063, open: false }, { number: 1089, open: true }], cars: {}, vehicles: [], prs: [], check: { head: 'c0ffee00', stale: [], unplaced: [], version: { main: '0.6.8' } }, files: [] };
  const table = lintMakeUp(/** @type {any} */ (facts), { board: false }).sections.find((s) => s.name === 'The table')?.items ?? [];
  assert.deepEqual(table.filter((i) => /#847/.test(i.text)), []);
  assert.ok(table.some((i) => i.level === 'ok' && /2 cars in the table, each a sub-issue/.test(i.text)), JSON.stringify(table));
});

const TAIL_ROWS = {
  trains_latest: [701, 702, 703].map((n) => ({ train_issue: String(n), state: 'arrived', state_at: '1793000000', kind: 'standard', short_name: `T${n}`, version: n === 702 ? '0.5.92' : null })),
  manual_steps_latest: [
    { train_issue: '701', step_id: '701:a', status: 'open', issue: '801', ordinal: '1', title: 'Apply it', kind: 'migration' },
    { train_issue: '701', step_id: '701:b', status: 'done', issue: '801', ordinal: '2', title: 'Flip it', kind: null },
    { train_issue: '703', step_id: '703:a', status: 'dropped', issue: null, ordinal: null, title: 'Old', kind: null },
  ],
  cars_latest: [{ train_issue: '701', pr: '11' }, { train_issue: '701', pr: '12' }, { train_issue: '702', pr: '21' }],
};

/** @param {string} sql */
const inList = (sql) => (/IN \(([\d,]+)\)/.exec(sql)?.[1] ?? '').split(',');

/** One train at a time, as readManual asked before #1332. @param {string} sql */
const perTrain = async (sql) => {
  const one = /train_issue = (\d+)/.exec(sql);
  if (one) return TAIL_ROWS.cars_latest.filter((r) => r.train_issue === one[1]).map((r) => ({ pr: r.pr }));
  return TAIL_ROWS[sql.includes('trains_latest') ? 'trains_latest' : 'manual_steps_latest'].filter((r) => inList(sql).includes(r.train_issue));
};

/** The union tailJournalSql asks for. @param {{ bigquery: string }} sql */
const union = async (sql) => {
  const src = { trains_latest: 'train', manual_steps_latest: 'step', cars_latest: 'car' };
  return Object.entries(TAIL_ROWS).flatMap(([table, rows]) => rows.filter((r) => inList(sql.bigquery).includes(r.train_issue)).map((r) => ({ src: src[/** @type {keyof typeof src} */ (table)], ...r })));
};

/** A column's BigQuery type, as the table behind its view declares it. @param {string} table @param {string} column */
const schemaType = (table, column) => {
  const fields = JSON.parse(fs.readFileSync(path.join(root, systemPrefix(), 'quality/schema', `${table}.json`), 'utf8'));
  const type = (fields.fields ?? fields).find((/** @type {any} */ f) => f.name === (column === 'state_at' ? 'recorded_at' : column))?.type;
  return ({ INTEGER: 'INT64', BOOLEAN: 'BOOL' })[type] ?? type;
};

/** The board's three arrived trains; each PR read lands in `asked`. */
function tailGh() {
  const board = github([701, 702, 703].map((number) => ({ number, body: body({ ticks: [true], state: 'arrived' }) }))).gh;
  /** @type {number[][]} */
  const asked = [];
  const gh = (/** @type {string[]} */ args) => {
    const q = args.find((a) => a.startsWith('query=')) ?? '';
    if (q.includes('pullRequest(number')) {
      const prs = [...q.matchAll(/pullRequest\(number: (\d+)\)/g)].map((m) => Number(m[1]));
      asked.push(prs);
      return JSON.stringify({ data: { repository: Object.fromEntries(prs.map((n) => [`p${n}`, { merged: true, mergedAt: AT, baseRefName: 'main', files: { totalCount: 1, nodes: [{ path: 'README.md', changeType: 'MODIFIED' }] } }])) } });
    }
    if (String(args[2] ?? '').includes('/pulls?')) return '';
    return board(args);
  };
  return { gh, asked };
}

// protects: the tick asking the journal three times per arrived train again (#1332), or a train's tail changing with the one query
test('#1332 one tick, three arrived trains: one manual-tail query, and every tail reads as before', async () => {
  const issue = /** @type {any} */ ({ body: '**Manual:** none', subIssues: [] });
  const road = async (/** @type {(sql: { bigquery: string, sqlite: string }) => Promise<any[]>} */ queryImpl) => {
    const { gh, asked } = tailGh();
    const got = await readRoad({
      gh, board: BOARD, token: () => 't', trainImpl: () => issue, closeOutsImpl: () => new Map(), commentsImpl: () => [], mainImpl: () => '', prsImpl: () => new Map(),
      manualImpl: (n, o) => readManual(n, { ...o, queryImpl: () => assert.fail('no query of its own') }),
      tailJournalImpl: (trains, o) => readTailJournal(trains, { ...o, queryImpl }),
    });
    return { got: new Map(got.filter((t) => t.manual).map((t) => [t.train, /** @type {any} */ (t.manual)])), asked };
  };
  /** @type {{ bigquery: string, sqlite: string }[]} */
  const sql = [];
  const once = await road(async (q) => (sql.push(q), union(q)));
  assert.equal(sql.length, 1, sql.map((q) => q.bigquery).join('\n'));
  assert.match(sql[0].bigquery, /trains_latest[\s\S]*manual_steps_latest[\s\S]*cars_latest/);
  assert.deepEqual([...once.got.keys()].sort(), [701, 702, 703]);
  const before = tailGh();
  let queries = 0;
  for (const n of [701, 702, 703]) {
    const was = await readManual(n, { issue, gh: before.gh, token: 't', queryImpl: async (q) => (queries++, perTrain(q)), journalImpl: (trains, o) => readJournal(trains, { ...o, queryImpl: async (q) => (queries++, perTrain(q)) }) });
    assert.deepEqual(once.got.get(n), was, `#${n}`);
  }
  assert.equal(queries, 9, 'three queries per train before');
  assert.deepEqual([once.asked, before.asked], [[[11, 12], [21]], [[11, 12], [21]]], "the same cars' PRs read");
  assert.match(JSON.stringify(once.got.get(701).open), /701:a/, "701's open step from the one query");
  const failed = await road(async () => { throw new Error('query: 503'); });
  for (const n of [701, 702, 703]) {
    const tail = failed.got.get(n);
    assert.equal(tail.manual, null, `#${n}`);
    assert.ok(tail.unread.includes('the journal') && tail.unread.includes('the migrations'), JSON.stringify(tail.unread));
  }
});

// protects: an arrived train read only for its tail writing no State line, so its card never sees the line move (#1990 C2)
test('#1990 every arrived train the tick reads, on the road or only for its tail, gets its State line row', async () => {
  const { gh } = tailGh();
  const issue = /** @type {any} */ ({ body: '**Manual:** none', subIssues: [] });
  const got = await readRoad({
    gh, board: BOARD, token: () => 't', trainImpl: () => issue, closeOutsImpl: () => new Map(), commentsImpl: () => [], mainImpl: () => '', prsImpl: () => new Map(),
    manualImpl: async () => /** @type {any} */ ({ manual: null, open: [], done: [], unread: [] }), tailJournalImpl: null,
  });
  assert.ok(got.some((t) => !('go' in t)), 'a train read only for its tail');
  const lines = valuesOf(got).filter((v) => v.input === 'state_line').map((v) => `#${v.train} ${v.value}`);
  assert.deepEqual(lines.sort(), ['#701 arrived', '#702 arrived', '#703 arrived']);
});

// protects: a row stamped when the ingest ends, after a journal move the read never saw, so a stale line outranks the move (#1990 C1)
test('#1990 the rows of a tick carry the moment its read began, and the read stamp the same', async () => {
  const file = path.join(tmp('read-start'), STATE_FILE);
  const j = journal();
  let clock = AT;
  const read = () => ((clock = LATER), [{ train: 1900, line: 'ready', go: null, weekly: 'default', tails: [] }]);
  await ingestInputs({ read, file, write: j.write, latest: async () => [], now: () => new Date(clock) });
  assert.deepEqual(j.writes.flat().map((r) => `${r.input} ${r.value} ${r.said_at}`).filter((s) => s.startsWith('state_line')), [`state_line ready ${AT}`]);
  assert.equal(fs.readFileSync(path.join(path.dirname(file), 'train-inputs.read'), 'utf8').trim(), AT);
});

// protects: a bare NULL in BigQuery's UNION ALL, which it types INT64 and refuses against a STRING or TIMESTAMP column (#1332)
test("#1332 the one query's padding: each column the same type in every branch, cast to its table's type on BigQuery", async () => {
  /** @type {{ bigquery: string, sqlite: string }[]} */
  const sent = [];
  await readTailJournal([701, 702], { queryImpl: async (q) => (sent.push(q), []) });
  const tables = { train: 'trains', step: 'manual_steps', car: 'cars' };
  const branches = sent[0].bigquery.split('\nUNION ALL\n');
  assert.equal(branches.length, 3);
  /** @type {Map<string, Set<string>>} */
  const typesOf = new Map();
  for (const b of branches) {
    const [, src, list] = /^SELECT (?:DISTINCT )?'(\w+)' AS src, train_issue, (.*) FROM /.exec(b) ?? assert.fail(b);
    const table = tables[/** @type {keyof typeof tables} */ (src)];
    for (const item of list.split(', ')) {
      const cast = /^CAST\(NULL AS (\w+)\) AS (\w+)$/.exec(item);
      assert.ok(cast || /^\w+$/.test(item), `${src}: ${item} is neither a column nor typed padding`);
      const [column, type] = cast ? [cast[2], cast[1]] : [item, schemaType(table, item)];
      if (!typesOf.has(column)) typesOf.set(column, new Set());
      /** @type {Set<string>} */ (typesOf.get(column)).add(type);
    }
  }
  assert.deepEqual([...typesOf].filter(([, types]) => types.size !== 1).map(([c, types]) => `${c}: ${[...types]}`), []);
  assert.doesNotMatch(sent[0].sqlite, /CAST\(/, "SQLite's text pads with a bare NULL, which its portable check never refuses");
});

test('#1858 the table, the dispatcher and the parse surface', () => {
  const schema = JSON.parse(fs.readFileSync(path.join(systemRoot(), 'quality/schema/train_inputs.json'), 'utf8'));
  const row = trainInputRow({ train: 1900, input: 'blocks:9001', value: 'next train', saidAt: AT });
  assert.deepEqual(Object.keys(row).sort(), writersColumns(schema).sort());
  assert.equal(ID_OF.train_inputs(row), `1900:blocks:9001:next train:${AT}`);
  assert.throws(() => trainInputRow({ train: 0, input: 'go', value: 'x', saidAt: AT }), /issue number/);
  assert.throws(() => trainInputRow({ train: 1900, input: 'go', value: '', saidAt: AT }), /empty part/);
  assert.match(fs.readFileSync(path.join(systemRoot(), 'quality/setup.sh'), 'utf8'), /^table train_inputs said_at train_issue,input "/m);

  const dispatch = fs.readFileSync(path.join(systemRoot(), 'train/dispatch.mjs'), 'utf8');
  assert.match(dispatch, /^import \{ ingestLine \} from '\.\/ingest\.mjs';$/m);
  assert.doesNotMatch(dispatch, /quality\/ingest-inbox\.mjs'/);
  const home = tmp('kick');
  assert.equal(kickEnv(config({ HOME: home, RT_QUALITY_OFF: '1' })).RT_QUALITY_OFF, '1', 'a kicked tick keeps the journal off');
  assert.equal(kickEnv(config({ HOME: home })).RT_QUALITY_OFF, undefined);

  assert.equal(bodyReaders(root).has(`${systemPrefix()}train/ingest.mjs`), false, 'ingest.mjs parses no body');
});
