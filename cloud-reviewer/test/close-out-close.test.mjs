import { test } from 'node:test';
import assert from 'node:assert/strict';

import { CLOSED_BY, closeOutClose, pendingMark } from '../../train/close-out-close.mjs';
import { manualStep } from '../../train/manual-step.mjs';

const NOW = '2026-11-05T12:00:00.000Z';

const body = ({ seven = ' ', step = 'x', six = 'x', twoB = 'x', extra = [] } = {}) =>
  [
    '<!-- - [ ] **9. a box in a comment** -->',
    '- [x] **0. Mobile sweep:** not needed: no app',
    '- [x] **1. Codex**',
    '- [ ] **1b. The end-to-end flows:** not needed: no reader flows',
    '- [x] **2. Triage**',
    `- [${twoB}] **2b. The release**`,
    `- [${six}] **6. The train report**`,
    `- [${seven}] **7. The owner's steps between trains**:`,
    `  - [${step}] Deploy the receiver <!-- step 51:7.1 -->`,
    ...extra,
    '- [x] **8. The retrospective**',
    '```',
    '- [ ] **3. a box in a fence**',
    '```',
  ].join('\n');

const MOVES = {
  ok: (write) => ({ journal: write() }),
  unrecorded: () => ({ journal: Promise.resolve({ ok: false, error: 'HTTP 403' }) }),
  rejected: () => ({ journal: Promise.reject(new Error('socket hang up')) }),
  board: (write) => {
    throw Object.assign(new Error('the board said no'), { journal: write() });
  },
};

function world({ text = body(), state = 'arrived', status = 'done', meanwhile = null, issueState = 'OPEN', move = 'ok' } = {}) {
  const w = { current: text, edits: [], closes: [], recorded: [], moves: [], states: [] };
  const gh = (args, input) => {
    const [a, b] = args;
    if (a === 'issue' && b === 'list') return JSON.stringify([{ number: 51, title: 'Close-out: train #50 (v0.7.1)', body: text, state: issueState }]);
    if (a === 'issue' && b === 'view') return JSON.stringify({ body: meanwhile ?? w.current });
    if (a === 'issue' && b === 'edit') return (w.edits.push(input), (w.current = input), '');
    if (a === 'issue' && b === 'close') return (w.closes.push(args), '');
    return assert.fail(`unexpected gh ${args.join(' ')}`);
  };
  const steps = [{ step_id: '51:7.1', train_issue: '50', status, issue: '51', ordinal: '1', title: 'Deploy the receiver' }];
  const queryImpl = async (sql) => (sql.includes('manual_steps_latest') ? steps : [{ train_issue: '50', state }]);
  const recordImpl = async (tables) => (w.recorded.push(tables), { ok: true });
  const moveImpl = async (issue, to) => (w.moves.push([issue, to]), { ok: true });
  const setStateImpl = (train, to, o) => (w.states.push([train, to]), MOVES[move](() => o.write({ trains: [{ train_issue: train, state: to }] })));
  const run = (o = {}) => closeOutClose({ gh, repo: 'o/r', token: 't', queryImpl, recordImpl, moveImpl, setStateImpl, now: NOW, ...o });
  return { w, gh, queryImpl, recordImpl, moveImpl, setStateImpl, run };
}

const CLOSED = '== #51: closed; train #50: arrived -> closed';

// protects: a finished close-out closes with step 7 ticked, its comment and its Done, and only then
test('close-out-close: every step done closes it, step 7 ticked first', async () => {
  const { w, run } = world();
  const r = await run();
  assert.deepEqual(r.lines, [CLOSED]);
  assert.equal(w.edits.length, 1);
  assert.match(w.edits[0], /^- \[x\] \*\*7\. The owner's steps/m);
  assert.deepEqual(w.edits[0].split('\n').filter((l, i) => body().split('\n')[i] !== l).length, 1, 'only step 7 ticks');
  assert.deepEqual(w.closes, [['issue', 'close', '51', '--repo', 'o/r', '--reason', 'completed', '--comment', CLOSED_BY]]);
  assert.deepEqual(w.moves, [[51, 'Done']]);
  assert.deepEqual(w.states, [[50, 'closed']]);
  assert.deepEqual(w.recorded.at(-1), { trains: [{ train_issue: 50, state: 'closed' }] }, 'the journal row goes through the injected writer');
});

// protects: a Done the board took, its journal row lost, said as "not Done" (#2574)
test('close-out-close: a Status not moved and a Done with its journal row lost are told apart', async () => {
  const lines = async (moved) => (await world().run({ moveImpl: async () => moved })).lines;
  assert.deepEqual(await lines({ ok: false, moved: true, error: 'its journal row was not written (HTTP 503)' }), ['== #51: closed; its Status is Done on the board, but its journal row was not written (HTTP 503); train #50: arrived -> closed']);
  assert.deepEqual(await lines({ ok: false, error: 'HTTP 502' }), ['== #51: closed; its Status is not Done: HTTP 502; train #50: arrived -> closed']);
});

// protects: a step 7 answered by its ticked none box, with no journal step, does not hold the close-out
test('close-out-close: a ticked none box answers step 7', async () => {
  const none = body().replace('  - [x] Deploy the receiver <!-- step 51:7.1 -->', '  - [x] none, nothing machine-wide');
  const { w, gh, queryImpl, recordImpl, moveImpl, setStateImpl } = world({ text: none });
  const empty = async (sql) => (sql.includes('manual_steps_latest') ? [] : queryImpl(sql));
  const r = await closeOutClose({ gh, repo: 'o/r', token: 't', queryImpl: empty, recordImpl, moveImpl, setStateImpl, now: NOW });
  assert.deepEqual(r.lines, [CLOSED]);
  assert.match(w.edits[0], /^- \[x\] \*\*7\./m);
  const open = world({ text: none.replace('  - [x] none', '  - [ ] none') });
  const held = await closeOutClose({ gh: open.gh, repo: 'o/r', token: 't', queryImpl: empty, recordImpl: open.recordImpl, moveImpl: open.moveImpl, setStateImpl: open.setStateImpl, now: NOW });
  assert.deepEqual(held.lines, ['#51: step 7 open']);
});

// protects: --dry-run decides on the ingested body and writes, closes and records nothing
test('close-out-close: --dry-run names it closable and writes nothing', async () => {
  const { w, run } = world();
  assert.deepEqual((await run({ dryRun: true })).lines, ['#51: closable']);
  assert.deepEqual([w.edits.length, w.closes.length, w.recorded.length, w.moves.length, w.states.length], [0, 0, 0, 0, 0]);
});

// protects: an open step, an unticked numbered box or a train not arrived each keeps it open, named
test('close-out-close: whatever holds it is named, and it stays open', async () => {
  const cases = [
    [{ status: 'open', text: body({ step: ' ' }) }, '#51: step 7 open, 7.1 "Deploy the receiver" open'],
    [{ text: body({ six: ' ' }) }, '#51: step 6 open'],
    [{ text: body({ twoB: ' ', six: ' ' }), state: 'running' }, '#51: its train is running, step 2b open, step 6 open'],
    [{ state: 'running' }, '#51: its train is running'],
    [{ text: 'no structure' }, '#51: no numbered step found'],
  ];
  for (const [o, line] of cases) {
    const { w, run } = world(o);
    assert.deepEqual((await run()).lines, [line]);
    assert.deepEqual([w.closes.length, w.moves.length, w.states.length], [0, 0, 0], line);
  }
});

// protects: an arrived train's unticked step 2b does not hold its close-out (#602)
test('close-out-close: arrival counts step 2b done', async () => {
  const { w, run } = world({ text: body({ twoB: ' ' }) });
  assert.deepEqual((await run()).lines, [CLOSED]);
  assert.equal(w.closes.length, 1);
});

// protects: a box added on the phone under a ticked step 7 is a step, and it holds the close-out
test('close-out-close: an unticked box under a ticked step 7 keeps it open', async () => {
  const { w, run } = world({ text: body({ seven: 'x', extra: ['  - [ ] Rotate the key'] }) });
  assert.deepEqual((await run()).lines, ['#51: 7.2 "Rotate the key" open']);
  assert.deepEqual(w.recorded[0].manual_steps.map((r) => [r.step_id, r.status]), [['51:7.2', 'open']]);
  assert.equal(w.closes.length, 0);
});

// protects: a body changed meanwhile is neither written over nor closed
test('close-out-close: a body changed since the read is not written and not closed', async () => {
  const raced = world({ meanwhile: `${body()}\n  - [x] ticked meanwhile` });
  assert.deepEqual((await raced.run()).lines, ['!! close-out #51 changed while it was rendered (a tick from the phone?): not written over, the next run renders it']);
  assert.deepEqual([raced.w.edits.length, raced.w.closes.length, raced.w.moves.length], [0, 0, 0]);
  const late = world({ text: body({ seven: 'x' }), meanwhile: `${body({ seven: 'x' })}\n` });
  assert.deepEqual((await late.run()).lines, ['!! close-out #51 changed while it was read (a tick from the phone?): not closed, the next run decides']);
  assert.deepEqual([late.w.edits.length, late.w.closes.length], [0, 0]);
});

// protects: manual-step's --done of the tail's last step closes the close-out in the same run
test('manual-step: the last step done closes its close-out; a running train does not', async () => {
  for (const [state, closed] of [['arrived', true], ['running', false]]) {
    const { w, gh, queryImpl, recordImpl, moveImpl, setStateImpl } = world({ text: body({ step: ' ' }), status: 'open', state });
    const r = await manualStep({ train: 50, action: 'done', step: '7.1', gh, token: 't', queryImpl, recordImpl, moveImpl, setStateImpl, now: NOW });
    assert.equal(r.ok, true, r.lines.join('\n'));
    assert.match(w.edits[0], /^- \[x\] \*\*7\.[\s\S]*^ {2}- \[x\] Deploy the receiver/m);
    assert.equal(r.lines.includes(CLOSED), closed, r.lines.join('\n'));
    assert.deepEqual([w.moves, w.states], closed ? [[[51, 'Done']], [[50, 'closed']]] : [[], []]);
  }
});

// protects: a second --add numbered from a copy that lags its first, so two steps share one id (#1339)
test('manual-step: sequential adds keep distinct ids while the local copy lags', async () => {
  const written = [];
  const queryImpl = async (sql, o) => (sql.includes('manual_steps_latest') && o?.from === 'write' ? written : []);
  const recordImpl = async (tables) => (written.push(...tables.manual_steps), { ok: true });
  const gh = (args) => (args[1] === 'list' ? '[]' : assert.fail(`unexpected gh ${args.join(' ')}`));
  for (const title of ['Rotate the key', 'Deploy the receiver']) {
    const r = await manualStep({ train: 50, action: 'add', title, gh, token: 't', queryImpl, recordImpl, now: NOW });
    assert.equal(r.ok, true, r.lines.join('\n'));
  }
  assert.deepEqual(written.map((r) => r.step_id), ['50:m1', '50:m2']);
});

// protects: a tick ingested again from a copy that still reads the step open, a second Done and box_ticked (#1339)
test('close-out-close: a step done in the write store is not ticked again from a lagging copy', async () => {
  const { w, gh, queryImpl, recordImpl, moveImpl, setStateImpl } = world({ status: 'done' });
  const stale = [{ step_id: '51:7.1', train_issue: '50', status: 'open', issue: '51', ordinal: '1', title: 'Deploy the receiver' }];
  const lagging = async (sql, o) => (o?.from !== 'write' && sql.includes('manual_steps_latest') ? stale : queryImpl(sql));
  const r = await closeOutClose({ gh, repo: 'o/r', token: 't', queryImpl: lagging, recordImpl, moveImpl, setStateImpl, now: NOW });
  assert.deepEqual(r.lines, [CLOSED]);
  assert.deepEqual(w.recorded.filter((t) => !t.trains), []);
});

// protects: a close-out a person closed by hand, its train still arrived, closes the train; --dry-run only names it
test('close-out-close: a closed close-out closes its arrived train', async () => {
  const dry = world({ text: body({ seven: 'x' }), issueState: 'CLOSED' });
  assert.deepEqual((await dry.run({ dryRun: true })).lines, ['#50: closable']);
  assert.deepEqual([dry.w.edits.length, dry.w.recorded.length, dry.w.states.length], [0, 0, 0]);
  const { w, run } = world({ text: body({ seven: 'x' }), issueState: 'CLOSED' });
  assert.deepEqual((await run()).lines, ['== #51 (closed before): train #50: arrived -> closed']);
  assert.deepEqual([w.closes.length, w.moves.length, w.edits.length, w.states], [0, 0, 0, [[50, 'closed']]]);
});

// protects: a closed close-out whose step 7 or a numbered stage is unfinished, or whose train is not arrived, moves no train
test('close-out-close: a closed close-out with work left, or a train not arrived, keeps its train', async () => {
  const cases = [
    [{ text: body({ seven: 'x', extra: ['  - [ ] Rotate the key'] }) }, ['#50: not closed, its closed close-out #51 holds it: 7.2 "Rotate the key" open']],
    [{ text: body({ seven: 'x', six: ' ' }) }, ['#50: not closed, its closed close-out #51 holds it: step 6 open']],
    [{ text: body({ seven: 'x' }), state: 'running' }, ['== no open close-out']],
    [{ text: body({ seven: 'x' }), state: 'closed' }, ['== no open close-out']],
  ];
  for (const [o, lines] of cases) {
    for (const dryRun of [false, true]) {
      const { w, run } = world({ ...o, issueState: 'CLOSED' });
      assert.deepEqual((await run({ dryRun })).lines, lines);
      assert.deepEqual([w.states.length, w.closes.length], [0, 0], lines[0]);
    }
  }
});

// protects: a move to closed that failed in the journal or on the board is said, marked on the close-out, and retried by the next run
test('close-out-close: a failed train move leaves the close-out closed and the next run retries it', async () => {
  const cases = [
    ['unrecorded', 'the journal did not record it (HTTP 403)', 'arrived'],
    ['rejected', 'socket hang up; the journal did not record it', 'arrived'],
    ['board', 'the board said no', 'closed'],
  ];
  for (const [move, why, after] of cases) {
    const { w, run } = world({ move });
    assert.deepEqual((await run()).lines, ['== #51: closed', `!! train #50 not closed: ${why}; the next run retries it`]);
    assert.equal(w.closes.length, 1);
    const marked = w.current;
    assert.ok(marked.endsWith(`\n${pendingMark(50)}`), move);
    const next = world({ text: marked, issueState: 'CLOSED', state: after });
    assert.deepEqual((await next.run()).lines, [`== #51 (closed before): train #50: ${after} -> closed`], move);
    assert.deepEqual([next.w.states, next.w.current], [[[50, 'closed']], body({ seven: 'x' })], move);
  }
});

// protects: completing or dropping the tail's last step closes both the close-out and its arrived train
test('manual-step: the last step done or dropped closes its arrived train too', async () => {
  for (const [action, why] of [['done', null], ['drop', 'moot']]) {
    const { w, gh, queryImpl, recordImpl, moveImpl, setStateImpl } = world({ text: body({ step: ' ' }), status: 'open' });
    const r = await manualStep({ train: 50, action, step: '7.1', why, gh, token: 't', queryImpl, recordImpl, moveImpl, setStateImpl, now: NOW });
    assert.ok(r.lines.includes(CLOSED), r.lines.join('\n'));
    assert.deepEqual(w.states, [[50, 'closed']]);
  }
});
