import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { MOVES } from '../../train/move-words.mjs';
import { linesOf, MOVE_FLAGS } from '../../train/ops/core/upgrade.mjs';

const entry = (move, state, more = {}) => ({ state, stage: 'merge', since: '2026-12-28T08:00:00.000Z', from: '9.0.0', to: '9.0.0', by: 'person', waits: null, pr: null, why: null, command: null, note: null, log: '/log', tail: null, trial: null, session: null, move, ...more });
const line = (e) => linesOf({ run: { deployments: { shop: e } }, deployments: [] })[0];
const said = (e) => [line(e).next, line(e).command];
const waits = (who, what) => ({ for: who, what, train: null });

// protects: a flag of the screen's own that rt upgrade does not take, or a kind of move it has no flag for (unit)
test("the screen's flags are the moves' own", () => {
  assert.deepEqual({ ...MOVE_FLAGS }, Object.fromEntries(Object.entries(MOVES).map(([move, { flag }]) => [move, flag])));
});

for (const [move, { flag }] of Object.entries(MOVES)) {
  const own = `rt upgrade ${flag} --deployment shop`;

  // protects: a begun move sent to the button, which leaves it as it is, or to a plain update (unit)
  test(`[2857-a0a40d] ${flag}: each state a person goes on from names the move's own command and never the button`, () => {
    const states = {
      merge: [entry(move, 'waiting', { waits: waits('owner', 'your merge of PR #7'), command: own }), 'Merge the pull request, then run:'],
      'a run, by a person': [entry(move, 'waiting', { waits: waits('run', 'train #12'), command: own }), 'The move does not go on by itself. Once that has ended, run:'],
      'a run, by the hub': [entry(move, 'waiting', { waits: waits('run', 'train #12'), by: 'hub' }), 'The move does not go on by itself. Once that has ended, run:'],
      'something else': [entry(move, 'waiting', { waits: waits('other', 'the lock is held'), command: own }), 'After that, run:'],
      failed: [entry(move, 'failed', { why: 'the tests failed', command: own }), 'To try the move again, run:'],
      'failed, no command on record': [entry(move, 'failed'), 'To try the move again, run:'],
      'cut short before its trial': [entry(move, 'stopped', { stage: null }), 'The move was cut short here. To go on with it, run:'],
    };
    for (const [name, [e, next]] of Object.entries(states)) assert.deepEqual(said(e), [next, own], name);

    const first = [`Run this first, then go on with ${own}:`, 'git branch -D x'];
    assert.deepEqual(said(entry(move, 'waiting', { waits: waits('owner', 'PR #7 is closed'), command: 'git branch -D x' })), first, 'a closed pull request');
    assert.deepEqual(said(entry(move, 'failed', { command: 'git branch -D x' })), first, 'a failure with a cure of its own');
    assert.doesNotMatch(JSON.stringify([...Object.values(states).map(([e]) => said(e)), first]), /button/);
  });

  // protects: a command offered for a move that runs, or that is done (unit)
  test(`${flag}: a move that is queued, runs or is done asks for nothing`, () => {
    for (const state of ['queued', 'running', 'updated']) assert.deepEqual(said(entry(move, state)), [null, null], state);
  });
}
