import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { build } from '../../train/snapshot.mjs';

const OLD = '2026-12-17T09:10:00.000Z';
const NEW = '2026-12-17T09:20:00.000Z';
const AT = '2026-12-17T09:25:00.000Z';
const TRAINS = [{ train_issue: '3', state: 'running', state_at: '2026-12-17T09:00:00.000Z', kind: null, short_name: 'First', version: '0.1.0' }];
const PR = { pr: 107, car_issue: 7, train_issue: 3, state: 'OPEN', branch: 'fix/7-first', opened_at: OLD, merged_at: null };
const STOP = { kind: 'refused', deployment: null, train: 3, car: 7, tool: null, what: 'the newer refusal', since: NEW, action: 'rule on it', pid: null };
const state = (stops) => ({ by: 'heartbeat', at: AT, repo: REPO, deployment: null, rowsAt: AT, journalError: null, dispatcher: null, beats: {}, lanes: {}, versions: null, closeoutReviewers: null, systemName: 'Shop', inbox: { rows: [], at: AT, error: null }, inputsAt: AT, inputsReadAt: AT, previous: null, stops });

function fresh(stops) {
  const inputs = [['roster', '7'], ['subs', '7']].map(([input, value]) => ({ train_issue: '3', input, value, said_at: AT }));
  const handbacks = [{ event_id: 'hb-107', pr: 107, ts: OLD, detail: 'blocked: the old attempt failed' }];
  const rows = { cars: [PR], reviews: [], tests: [], costs: [], steps: [], gates: [], handbacks, roles: [], events: [], inputs, trains: TRAINS };
  return build({ trains: TRAINS }, { ...state(stops), status: { rows, error: null } });
}

const carry = (previous, stops) => build(null, { ...state(stops), rowsAt: null, journalError: 'offline', inbox: null, status: { rows: null, error: 'offline', carried: true }, previous });
const shown = (snap) => snap.status.waiting.map((w) => [w.kind, w.car, w.what, w.since]);

// protects: [2518-c9ea5e] a stop cleared while the journal is unread gives the car's older hand-back back on a carry (C1 of PR #2533).
test('[2518-c9ea5e] clearing a newer stop on a carried snapshot brings back the hand-back it stood in for', () => {
  const replaced = fresh([STOP]);
  assert.deepEqual(shown(replaced), [['refused', 7, 'the newer refusal', NEW]]);
  assert.deepEqual(shown(carry(replaced, [STOP])), [['refused', 7, 'the newer refusal', NEW]]);
  assert.deepEqual(shown(carry(replaced, [])), [['blocked', 7, 'the old attempt failed', OLD]]);
});
