import { test } from 'node:test';
import assert from 'node:assert/strict';

import { moveStatus, statusEvent, timings } from '../../quality/statuses.mjs';
import { manualCarValues } from '../../quality/project-fields.mjs';
import { startsOf } from '../../quality/backfill-statuses.mjs';
import { readyToDeploy } from '../car-report.mjs';

const FIELDS = [{ id: 'S', name: 'Status', options: [{ id: 'todo', name: 'Todo' }, { id: 'ip', name: 'In Progress' }, { id: 'rd', name: 'Ready for Deployment' }, { id: 'done', name: 'Done' }] }];
const board = (status, updatedAt = '2026-10-08T19:00:00Z') => {
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    const q = String(args.find((a) => String(a).startsWith('query=')) ?? '');
    if (q.includes('fieldValueByName')) return JSON.stringify({ data: { repository: { issue: { projectItems: { nodes: [{ id: 'item', project: { number: 2 }, fieldValueByName: status ? { name: status, updatedAt } : null }] } } } } });
    if (args[0] === 'project' && args[1] === 'view') return 'P';
    if (args[0] === 'project' && args[1] === 'field-list') return JSON.stringify({ fields: FIELDS });
    return '{}';
  };
  return { gh, calls, writes: () => calls.filter((a) => String(a.at(-1)).startsWith('query=mutation')) };
};

test('moves forward only, records each move, and catches a move made by hand', async () => {
  const rows = [];
  const recordImpl = async (r) => rows.push(...r.car_events);
  const now = new Date('2026-10-08T20:00:00Z');
  const todo = board('Todo');
  assert.deepEqual(await moveStatus(613, 'In Progress', { gh: todo.gh, recordImpl, now, source: 't' }), { ok: true, moved: true, from: 'Todo', to: 'In Progress' });
  assert.match(todo.writes()[0].at(-1), /singleSelectOptionId: "ip"/);
  assert.deepEqual(rows.map((r) => [r.stage, r.ts, r.detail]), [['status_in_progress', '2026-10-08T20:00:00.000Z', '#613']]);

  rows.length = 0;
  const done = board('Done', '2026-10-08T18:49:51Z');
  const back = await moveStatus(613, 'In Progress', { gh: done.gh, recordImpl, now, source: 't' });
  assert.deepEqual([back.moved, back.to, done.writes().length], [false, 'Done', 0], 'never backwards');
  assert.deepEqual(rows.map((r) => [r.stage, r.ts]), [['status_done', '2026-10-08T18:49:51.000Z']], 'the status found is recorded at its own moment');

  const ready = board('Ready for Deployment');
  const backstop = await moveStatus(613, 'In Progress', { gh: ready.gh, recordImpl, now, source: 't', from: ['Todo'] });
  assert.equal(backstop.moved, false);
  const none = board(null);
  assert.equal((await moveStatus(616, 'In Progress', { gh: none.gh, recordImpl, now, source: 't', from: ['Todo'] })).moved, true, 'no Status at all is Todo');
});

// protects: a release's own Done row skipped by moveDone because an observed row was lost
test('#2574 with no move to make, a lost observed row is said and the answer stays ok', async () => {
  const r = await moveStatus(613, 'Done', { gh: board('Done').gh, recordImpl: async () => ({ ok: false, error: 'HTTP 503' }), source: 't' });
  assert.deepEqual(r, { ok: true, moved: false, from: 'Done', to: 'Done', error: 'its journal row was not written (HTTP 503)' });
});

test('a Status option the board lacks is never made, and nothing throws', async () => {
  const b = board('Todo');
  const gh = (args) => (args[1] === 'field-list' ? JSON.stringify({ fields: [{ id: 'S', name: 'Status', options: [{ id: 'todo', name: 'Todo' }] }] }) : b.gh(args));
  const r = await moveStatus(613, 'Ready for Deployment', { gh, recordImpl: async () => {}, source: 't' });
  assert.equal(r.ok, false);
  assert.match(r.error, /no Status option "Ready for Deployment"/);
  assert.equal(b.calls.filter((a) => /createProjectV2Field|updateProjectV2Field\(/.test(String(a.at(-1)))).length, 0);
});

test('Dev Time and Release Time from the moves, with the merge for a car before them', () => {
  const ev = (stage, ts, detail = null) => ({ stage, ts, detail });
  const full = [ev('status_in_progress', '2026-10-08T10:00:00Z'), ev('status_ready', '2026-10-08T11:00:00Z'), ev('status_ready', '2026-10-08T11:30:00Z'), ev('merged', '2026-10-08T11:35:00Z'), ev('status_done', '2026-10-08T11:40:00Z')];
  assert.deepEqual(timings(full), { 'Dev Time (min)': 90, 'Release Time (min)': 10 });
  const before = [ev('status_in_progress', '2026-10-08T17:27:37Z'), ev('merged', '2026-10-08T18:49:48Z'), ev('production_verified', '2026-10-08T18:52:00Z')];
  assert.deepEqual(timings(before), { 'Dev Time (min)': 82, 'Release Time (min)': 2 });
  assert.deepEqual(timings([ev('merged', '2026-10-08T18:49:48Z')]), { 'Dev Time (min)': null, 'Release Time (min)': null });
  assert.deepEqual(timings([ev('status_in_progress', '2026-10-08T10:00:00Z'), ev('status_done', '2026-10-08T10:45:00Z')], { manual: true }), { 'Dev Time (min)': 45, 'Release Time (min)': null });
  assert.equal(statusEvent({ issue: 613, status: 'Todo', ts: '2026-10-08T10:00:00Z', source: 't' }), null, 'Todo is no move');
});

test('ready for deployment when the tests pass and the last round blocks nothing', () => {
  const round = (head, findings, gate = 'PASS') => ({ head, sonnet: { ran: true, gate }, findings });
  const f = (severity, verdict) => ({ kind: 'kept', severity, verdict, p2Kind: 'other' });
  assert.equal(readyToDeploy({ rounds: [round('a', [])], testsPassed: true, head: 'a' }), true);
  assert.equal(readyToDeploy({ rounds: [{ head: 'a', gemini: { ran: true, gate: 'PASS' }, findings: [] }], testsPassed: true, head: 'a' }), false, 'Gemini alone');
  assert.equal(readyToDeploy({ rounds: [{ head: 'a', codex: { ran: true, gate: 'PASS' }, findings: [] }], testsPassed: true, head: 'a' }), false, 'Codex alone: Sonnet gives a round its place (#1567)');
  assert.equal(readyToDeploy({ rounds: [round('a', [], 'FAIL (used a tool outside the read allowlist: run_shell_command)')].map((r) => ({ ...r, sonnet: { ...r.sonnet, changedRead: 0 } })), testsPassed: true, head: 'a' }), false);
  assert.equal(readyToDeploy({ rounds: [round('a', [], 'FAIL (used a tool outside the read allowlist: run_shell_command)')].map((r) => ({ ...r, sonnet: { ...r.sonnet, changedRead: 3 } })), testsPassed: true, head: 'a' }), true);
  assert.equal(readyToDeploy({ rounds: [round('a', [])], testsPassed: false, head: 'a' }), false);
  assert.equal(readyToDeploy({ rounds: [], testsPassed: true, head: 'a' }), false, 'no review yet');
  assert.equal(readyToDeploy({ rounds: [round('a', [f('P2', 'real')])], testsPassed: true, head: 'b' }), false, 'round 2 must check the fix');
  assert.equal(readyToDeploy({ rounds: [round('a', [f('P2', 'pending')])], testsPassed: true, head: 'a' }), false);
  assert.equal(readyToDeploy({ rounds: [round('a', [f('P2', 'real')]), round('b', [f('P2', 'false')])], testsPassed: true, head: 'b' }), true);
  const three = [round('a', [f('P1', 'real')]), round('b', [f('P2', 'real')]), round('c', [f('P2', 'real')])];
  assert.equal(readyToDeploy({ rounds: three, testsPassed: true, head: 'c' }), true, 'a round-3 P2 goes to the known issues');
  three[2].findings = [f('P1', 'real')];
  assert.equal(readyToDeploy({ rounds: three, testsPassed: true, head: 'c' }), false, 'a round-3 P1 is fixed first');
  assert.equal(readyToDeploy({ rounds: three, testsPassed: true, head: 'd' }), false, '...its fix verified at the new head (#1575)');
  three[2].findings = [{ ...f('P1', 'real'), fixed: { head: 'd', by: { host: 'claude-code', session: 'v' } } }];
  assert.equal(readyToDeploy({ rounds: three, testsPassed: true, head: 'd' }), true, '...and then no round 4 is waited for');
});

test('a manual car: Dev Time, Live and its session, nothing else', () => {
  const v = manualCarValues({ events: [{ stage: 'status_in_progress', ts: '2026-10-08T14:00:00Z' }, { stage: 'status_done', ts: '2026-10-08T14:47:00Z' }], closedAt: '2026-10-08T22:30:00Z', session: { requests: 40, costUsd: 3.456, unpriced: 0 } });
  assert.deepEqual([v['Dev Time (min)'], v.Live, v['API price (USD)']], [47, '2026-10-09', 3.46]);
  assert.equal('Train' in v, false);
  for (const k of ['Version', 'Rounds', 'Test runs', 'Passed (%)', 'Release Time (min)', 'Findings real', 'Human equivalent (h)']) assert.equal(v[k], null, k);
  const bare = manualCarValues({ closedAt: '2026-10-08T16:47:09Z' });
  assert.deepEqual([bare['Dev Time (min)'], bare.Live, bare['API price (USD)']], [null, '2026-10-08', null]);
});

test("a train's start comments are its cars' In Progress moments", () => {
  const comments = [
    { body: '**Train started** ...\n\n**Car 2 (#600) started:** worktree ...', created_at: '2026-10-08T17:27:37Z' },
    { body: '**Car 2 (#600) landed: v0.1.239.0** ...', created_at: '2026-10-08T18:55:00Z' },
    { body: '**Car 3 (#474) started:** gate GO ...', created_at: '2026-10-08T18:54:13Z' },
    { body: '**Car 3 (#474) started:** again', created_at: '2026-10-08T19:10:00Z' },
  ];
  assert.deepEqual(startsOf(comments), [[600, '2026-10-08T17:27:37Z'], [474, '2026-10-08T18:54:13Z']]);
});

test('Release Time ends at the Done a tool made, and a release has one Done row', () => {
  const ev = (stage, ts, event_id = null) => ({ stage, ts, event_id });
  const events = [
    ev('status_in_progress', '2026-10-08T10:00:00Z'),
    ev('status_ready', '2026-10-08T11:00:00Z'),
    ev('status_done', '2026-10-08T11:05:00Z', '#9:status_done:observed:2026-10-08T11:05:00.000Z'),
    ev('status_done', '2026-10-08T11:09:00Z', '#9:status_done:release:0.1.241'),
  ];
  assert.deepEqual(timings(events), { 'Dev Time (min)': 60, 'Release Time (min)': 9 });
  assert.equal(timings(events.slice(0, 3))['Release Time (min)'], 5);
  const early = [ev('status_in_progress', '2026-10-08T10:00:00Z'), ev('status_ready', '2026-10-08T10:20:00Z'), ev('status_done', '2026-10-08T10:30:00Z'), ev('status_ready', '2026-10-08T11:00:00Z')];
  assert.deepEqual(timings(early), { 'Dev Time (min)': 20, 'Release Time (min)': 10 });
  const a = statusEvent({ issue: 9, status: 'Done', ts: '2026-10-08T11:09:00Z', source: 'prod-verify', key: 'release:0.1.241' });
  const b = statusEvent({ issue: 9, status: 'Done', ts: '2026-10-08T12:00:00Z', source: 'prod-verify', key: 'release:0.1.241' });
  assert.equal(a.event_id, b.event_id);
});

test('a real P0, an unrated severity, or a real dropped claim blocks Ready', () => {
  const round = (findings) => ({ head: 'a', sonnet: { ran: true, gate: 'PASS' }, findings });
  for (const f of [{ kind: 'kept', severity: 'P0', verdict: 'real' }, { kind: 'kept', severity: '?', verdict: 'real' }, { kind: 'dropped', severity: 'P1', verdict: 'real' }, { kind: 'stray', severity: 'P1', verdict: 'real' }]) {
    assert.equal(readyToDeploy({ rounds: [round([f])], testsPassed: true, head: 'a' }), false, JSON.stringify(f));
  }
  assert.equal(readyToDeploy({ rounds: [round([{ kind: 'dropped', severity: 'P1', verdict: 'unchecked' }])], testsPassed: true, head: 'a' }), true, 'judged and not real: no block');
});

test("the move to Done carries the release's key", async () => {
  const rows = [];
  const b = board('Ready for Deployment');
  await moveStatus(9, 'Done', { gh: b.gh, recordImpl: async (r) => rows.push(...r.car_events), source: 'prod-verify', key: 'release:0.1.241', now: new Date('2026-10-08T21:00:00Z') });
  const made = rows.find((r) => !r.event_id.includes(':observed:'));
  assert.equal(made.event_id, '#9:status_done:release:0.1.241');
});

test("a car's second release is timed from its own merge", () => {
  const ev = (stage, ts, event_id = null) => ({ stage, ts, event_id });
  const twice = [
    ev('status_in_progress', '2026-10-07T10:00:00Z'),
    ev('status_ready', '2026-10-07T11:00:00Z'),
    ev('merged', '2026-10-07T11:05:00Z'),
    ev('status_done', '2026-10-07T11:10:00Z', '#587:status_done:release:0.1.235'),
    ev('merged', '2026-10-08T09:00:00Z'),
    ev('status_done', '2026-10-08T09:10:00Z', '#587:status_done:release:0.1.236'),
  ];
  assert.deepEqual(timings(twice), { 'Dev Time (min)': 60, 'Release Time (min)': 10 });
  assert.equal(timings(twice.slice(0, 4))['Release Time (min)'], 10);
});
