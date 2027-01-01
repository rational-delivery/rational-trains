// @ts-check
// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createIssue } from '../../cloud-reviewer/known-issue.mjs';
import { fillManualCars, manualCarFields, observeStatus, projectFields, readManual } from '../../quality/project-fields.mjs';
import { moveStatus } from '../../quality/statuses.mjs';
import { trainBoard } from '../../quality/train-board.mjs';
import { markTable, trainMarks } from '../../quality/train-marks.mjs';

// No board for every case here; an unset number falls back to the checkout's own file, so `none` says it outright.
process.env.RT_BOARD_NUMBER = 'none';

const BOARD = /projectItems|projectv2/i;

/** @param {(args: string[], input?: string) => string | undefined} answer */
function github(answer) {
  /** @type {string[]} */
  const log = [];
  /** @param {string[]} args @param {string} [input] */
  const gh = (args, input) => {
    const line = args.join(' ');
    log.push(line);
    if (args[0] === 'project' || BOARD.test(line)) throw new Error('INSUFFICIENT_SCOPES: no read:project');
    const out = answer(args, input);
    if (out === undefined) throw new Error(`unexpected gh ${line.slice(0, 160)}`);
    return out;
  };
  return { gh, log, board: () => log.filter((l) => l.startsWith('project ') || BOARD.test(l)) };
}

const quiet = async (/** @type {() => Promise<any>} */ run) => {
  const write = process.stderr.write;
  process.stderr.write = () => true;
  try {
    return await run();
  } finally {
    process.stderr.write = write;
  }
};

// protects: rt#212: the gate's start keeps Dev Time's start and the signal's "started" with no board
test('#212: train-board --post --start writes two status_in_progress rows and no board call', async () => {
  const w = github((args) => {
    const q = String(args.find((a) => a.startsWith('query=')) ?? '');
    if (q.includes('issue(number: 9800) { title body createdAt')) return JSON.stringify({ data: { repository: { issue: { repository: { nameWithOwner: 'example-owner/example-repo' }, title: 'Autopilot train: Next 0.7.20', body: '**Version:** 0.7.20\n**State:** running', createdAt: '2026-11-03T08:00:00Z', subIssues: { nodes: [{ number: 9801, title: 'one', state: 'OPEN', repository: { nameWithOwner: 'example-owner/example-repo' } }], pageInfo: { hasNextPage: false } } } } } });
    return undefined;
  });
  /** @type {any[]} */
  const rows = [];
  const recordImpl = async (/** @type {any} */ t) => (rows.push(...t.car_events), { ok: true });
  const read = () => [];
  const now = new Date('2026-11-03T09:00:00Z');
  const r = await trainBoard(9800, { post: true, start: 9801, gh: w.gh, json: (args) => JSON.parse(w.gh(args)), moveImpl: (issue, status, o) => moveStatus(issue, status, { ...o, recordImpl, read, now }) });
  assert.deepEqual([r.ok, r.board, [...r.numbers]], [true, 'off', [[9801, 1]]]);
  assert.deepEqual(rows.map((x) => [x.stage, x.detail, x.source]), [['status_in_progress', '#9801', 'train-board'], ['status_in_progress', '#9800', 'train-board']]);
  assert.deepEqual(w.board(), []);
});

// protects: rt#212: the car's costs are the journal's: written as before, and the board skipped
test('#212: project-fields --post writes car_costs and no board call; the manual car and observed Status write nothing', async () => {
  const w = github((args) => (args[0] === 'pr' && args[1] === 'view' ? JSON.stringify({ files: [{ path: 'a.mjs', additions: 10, deletions: 2 }], headRefName: 'feat/9801-one', mergeCommit: { oid: 'abc1234' } }) : args[0] === 'issue' && args[1] === 'view' ? JSON.stringify({ closedAt: '2026-11-03T10:00:00Z' }) : undefined));
  const car = { pr: 9850, car_issue: 9801, train_issue: 9800, branch: 'feat/9801-one', merge_commit: 'abc1234', opened_at: '2026-11-03T08:00:00Z' };
  /** @type {any[]} */
  const written = [];
  const r = await quiet(() =>
    projectFields(9850, { post: true, gh: w.gh, readCarImpl: async () => ({ car, events: [], reviews: [{ round: '1', source: 'car-report', cost_usd: '1' }], tests: [{ cost_usd: '0.5', verdict: 'PASSED' }] }), queryImpl: async () => [], sessionsImpl: async () => new Map(), recordImpl: async (/** @type {any} */ t) => (written.push(...t.car_costs), { ok: true }), diffImpl: () => null, token: 't', startImpl: async () => assert.fail('no label is made with no board') }),
  );
  assert.deepEqual([r.ok, r.board, r.issue], [true, 'off', 9801]);
  assert.deepEqual(written.map((x) => [x.pr, x.car_issue]), [[9850, 9801]]);

  const manual = await manualCarFields(9802, { post: true, gh: w.gh, queryImpl: async () => [], sessionsImpl: async () => new Map(), recordImpl: async () => assert.fail('nothing written'), token: 't', markImpl: async () => assert.fail('no mark checked') });
  assert.deepEqual([manual.ok, manual.board, manual.values.Live], [true, 'off', '2026-11-03']);
  assert.equal(await observeStatus(9801, { gh: w.gh, recordImpl: async () => assert.fail('the journal holds the moves already'), source: 't' }), null);
  assert.deepEqual(await fillManualCars(9800, { gh: w.gh, queryImpl: async () => assert.fail('nothing read') }), []);
  assert.deepEqual(w.board(), []);
});

// protects: rt#212: step 7's ingest still runs with no board, and no option is renamed
test('#212: train-marks --train N --post ingests a ticked step 7 and renames nothing; with no --train it reads the index', async () => {
  const box = (/** @type {number} */ k, ticked = false) => `  - [${ticked ? 'x' : ' '}] **Step ${k}** of Owner's: the exact command.`;
  let closeOut = ['- [x] **6. The train report**', "- [x] **7. The owner's steps between trains, listed:**", box(1), box(2), '- [x] **8. The retrospective**'].join('\n');
  const w = github((args, input) => {
    if (args[0] === 'issue' && args[1] === 'view') return JSON.stringify({ body: closeOut });
    if (args[0] === 'issue' && args[1] === 'edit') return ((closeOut = String(input)), '');
    return undefined;
  });
  const issue = { title: 'Autopilot train: Types & Shape', body: '**State:** arrived\n**Manual:** none left', createdAt: '2026-10-13T10:00:00Z', cars: [], subIssues: [] };
  const trainsRow = { train: 700, state: 'arrived', stateAt: null, kind: null, shortName: 'Types & Shape', version: '0.5.15' };
  /** @type {any[]} */
  let steps = [];
  /** @type {any[]} */
  const written = [];
  /** @param {boolean} post @param {Record<string, any>} [over] */
  const run = (post, over = {}) =>
    trainMarks({
      trains: [700],
      post,
      gh: w.gh,
      tokenImpl: () => 't',
      manualImpl: (t, o) => readManual(t, { ...o, queryImpl: async () => [] }),
      readTrainImpl: () => issue,
      journalImpl: async () => ({ trains: new Map([[700, trainsRow]]), steps: new Map([[700, steps]]) }),
      closeOutsImpl: () => new Map([[700, { number: 931, title: 'Close-out: train #700 (v0.5.15.0)', body: closeOut }]]),
      recordImpl: async (/** @type {any} */ tables) => (written.push(tables), { ok: true }),
      indexImpl: () => assert.fail('--train names the trains'),
      now: '2026-11-03T18:00:00.000Z',
      ...over,
    });
  const first = await quiet(() => run(true));
  assert.deepEqual(written[0].manual_steps.map((/** @type {any} */ r) => [r.step_id, r.status]), [['931:7.1', 'open'], ['931:7.2', 'open']]);
  steps = written[0].manual_steps.map((/** @type {any} */ r) => ({ stepId: r.step_id, train: 700, status: r.status, issue: r.issue, ordinal: r.ordinal, title: r.title, why: r.why, blocks: null, owner: r.owner, ts: r.ts, recordedAt: r.recorded_at, source: r.source }));
  assert.deepEqual([first.board, first.changed, first.wrote, first.rows[0].manual], ['off', [], false, true]);
  assert.match(markTable(first.rows), /\| no board: the mark would be on \|$/m);

  closeOut = closeOut.replace('- [ ] **Step 1**', '- [x] **Step 1**');
  const ticked = await quiet(() => run(true));
  assert.deepEqual(written[1].manual_steps.map((/** @type {any} */ r) => [r.step_id, r.status]), [['931:7.1', 'done']]);
  assert.deepEqual(written[1].train_events.map((/** @type {any} */ r) => r.event_id), ['700:box_ticked:931:7.1']);
  assert.deepEqual([ticked.changed, ticked.wrote, ticked.rows[0].name, ticked.rows[0].warning], [[], false, '· #700 ·', null]);

  const listed = await quiet(() => run(false, { trains: null, indexImpl: () => [{ train_issue: '700', state: 'arrived' }, { train_issue: '600', state: 'closed' }] }));
  assert.deepEqual(listed.rows.map((/** @type {any} */ r) => r.train), [700]);
  assert.deepEqual(w.board(), []);
});

// protects: rt#212: a known-issues list is filed with no board, and nothing said about one
test('#212: createIssue files the list with no board call', () => {
  const w = github((args) => (args[0] === 'issue' && args[1] === 'view' ? JSON.stringify({ milestone: { title: 'Phase 5' } }) : args[0] === 'issue' && args[1] === 'create' ? 'https://github.com/example-owner/example-repo/issues/9901\n' : undefined));
  /** @type {string[]} */
  const said = [];
  const write = process.stderr.write;
  process.stderr.write = (/** @type {any} */ s) => (said.push(String(s)), true);
  try {
    assert.equal(createIssue(9800, ['- [ ] one line'], { gh: w.gh }), 9901);
  } finally {
    process.stderr.write = write;
  }
  assert.deepEqual([w.board(), said], [[], []]);
  assert.equal(w.log.length, 2);
});
