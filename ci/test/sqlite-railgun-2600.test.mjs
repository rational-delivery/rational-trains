import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';

const AT = '2026-12-21T12:00:00.000Z';
const MODEL = 'gpt-6.3-astra';
const car = (issue, pr, extra = {}) => ({ repo: REPO, car_issue: issue, pr, train_issue: 39, branch: `fix/${issue}-car`, opened_at: AT, merged_at: '2026-12-21T13:00:00.000Z', developer_model: null, developer_effort: null, ...extra });
const turn = (issue, n, effort, extra = {}) => ({ repo: REPO, car_issue: issue, train_issue: 39, execution: `codex:car-${issue}`, turn: n, executor: 'codex', model: MODEL, effort, pr: null, outcome: 'done', source: 'fixture', recorded_at: AT, ...extra });

function onRows(cars, turns, check) {
  const db = fixtureJournal({ rows: { turn_usage: turns }, asRows: { cars_latest: cars } });
  try {
    // SELECT * keeps an absent effort_from a test assertion, not a SQL load error.
    check(db.query('SELECT * FROM v_railgun ORDER BY car_issue'));
  } finally {
    db.close();
  }
}

test('[2600-f22851] SQLite replays Codex cars 29 and 30 from their turns, including each first turn before a PR', () => {
  onRows([car(29, 44), car(30, 45), car(31, 46, { developer_model: 'claude-opus-5-5', developer_effort: 'high' })],
    [turn(29, 1, 'medium'), turn(30, 1, 'high'), turn(30, 2, 'high', { pr: 45 })], (rows) => {
      assert.deepEqual(rows.map((r) => [Number(r.car_issue), r.developer_model, r.developer_effort, r.effort, r.slice]), [
        [29, MODEL, 'medium', 'medium', `${MODEL} · medium`],
        [30, MODEL, 'high', 'high', `${MODEL} · high`],
        [31, 'claude-opus-5-5', 'high', 'high', 'claude-opus-5-5 · high'],
      ]);
      assert.deepEqual(rows.map((r) => r.effort_from), ['driver', 'driver', 'transcript']);
    });
});

test('[2600-f22851] SQLite joins turn evidence by both car and train, excludes commands and keeps repositories apart', () => {
  onRows([car(29, 44)], [
    turn(29, 1, 'medium'),
    turn(29, 1, 'low', { train_issue: 38, execution: 'codex:other-train' }),
    turn(29, 1, 'high', { repo: 'another-owner/another-repo' }),
    turn(30, 1, 'xhigh', { pr: 44 }),
    turn(29, 1, 'xhigh', { executor: 'command', execution: 'command:fixture' }),
  ], ([r]) => {
    assert.equal(r.developer_effort, 'medium');
    assert.equal(r.developer_model, MODEL);
    assert.equal(r.effort_from, 'driver');
  });
});

test('[2600-f22851] a mixed-effort retry cannot lose its NULL-PR first turn and become a single high effort', () => {
  onRows([car(29, 44)], [turn(29, 1, 'medium', { outcome: 'failed' }), turn(29, 2, 'high', { pr: 44 })], ([r]) => {
    assert.equal(r.developer_effort, null);
    assert.equal(r.developer_model, MODEL);
    assert.equal(r.effort, 'no effort data');
    assert.equal(r.slice, MODEL);
    assert.equal(r.effort_from, null);
  });
});

test('[2600-f22851] agreement on effort does not invent agreement on the model across retries', () => {
  onRows([car(29, 44)], [turn(29, 1, 'high'), turn(29, 2, 'high', { pr: 44, model: 'gpt-6.2-astra' })], ([r]) => {
    assert.equal(r.developer_model, null);
    assert.equal(r.developer_effort, 'high');
    assert.equal(r.effort, 'high');
    assert.equal(r.slice, 'no model data · high');
    assert.equal(r.effort_from, 'driver');
  });
});

test('[2600-f22851] transcript values take precedence and cars with no execution evidence keep the existing labels', () => {
  onRows([car(29, 44, { developer_model: 'claude-opus-5-5', developer_effort: 'xhigh' }), car(30, 45)], [turn(29, 1, 'medium')], ([seen, unknown]) => {
    assert.equal(seen.developer_model, 'claude-opus-5-5');
    assert.equal(seen.developer_effort, 'xhigh');
    assert.equal(seen.effort, 'xhigh');
    assert.equal(seen.slice, 'claude-opus-5-5 · xhigh');
    assert.equal(seen.effort_from, 'transcript');
    assert.equal(unknown.developer_model, null);
    assert.equal(unknown.developer_effort, null);
    assert.equal(unknown.effort, 'no effort data');
    assert.equal(unknown.slice, 'no model data');
    assert.equal(unknown.effort_from, null);
  });
});
