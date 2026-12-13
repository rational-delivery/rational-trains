import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { healthLines, linksView, trainPane } from '../../hooks/train-pane.mjs';
import { hubView } from '../../hooks/ui-kit.mjs';
import { knownOf } from '../../train/ops/core/cars.mjs';
import { movedKeys } from '../../train/ops/core/diff.mjs';
import { allViews } from '../../train/ops/core/model.mjs';
import { qualityView } from '../../train/ops/core/quality.mjs';
import { telemetryView } from '../../train/ops/core/telemetry.mjs';
import { tailsView } from '../../train/ops/core/triage.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const raw = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/ops/raw.json'), 'utf8'));
const ok = (data) => ({ ok: true, data });

// protects: a changed train or car the page never marks, or one marked that did not change
test('movedKeys: a train whose state, cars done or tail moved, and each car whose state moved; nothing new or gone', () => {
  const was = {
    1: { state: 'running', cars_done: 1, tail: false, cars: [{ n: 10, state: 'ready' }, { n: 12, state: 'planned' }] },
    2: { state: 'arrived', cars_done: 3, tail: false },
    3: { state: 'running', cars_done: 0, tail: false },
  };
  const now = {
    1: { state: 'running', cars_done: 1, tail: false, cars: [{ n: 10, state: 'merged' }, { n: 11, state: 'ready' }, { n: 12, state: 'planned' }] },
    2: { state: 'arrived', cars_done: 3, tail: true },
    3: null,
    4: { state: 'draft', cars_done: 0, tail: false, cars: [] },
  };
  assert.deepEqual(movedKeys(was, now), ['c:1:10', 't:2']);
  assert.deepEqual(movedKeys(null, now), [], 'a first read moves nothing');
  assert.deepEqual(movedKeys(was, undefined), []);
});

// protects: a Telemetry section whose tool answered with no rows, or rows missing a field, read as a failure or a zero
test('telemetryView: an answer with no rows is an empty section; a missing figure is null, a missing day the build start', () => {
  const empty = telemetryView({ calls: Object.fromEntries(['scorecard', 'tests_trend', 'coverage', 'flaky_files', 'slowest_files', 'compute_costs', 'static_analysers'].map((k) => [k, ok({})])) });
  for (const k of ['scorecard', 'tests', 'coverage', 'flaky', 'slowest', 'compute', 'analysers']) assert.deepEqual([empty[k].ok, empty[k].rows], [true, []], k);
  assert.deepEqual([empty.analysers.branch, empty.analysers.run], [null, null]);
  const view = telemetryView({
    heavy_at: '2026-11-19T06:00:00Z',
    calls: {
      tests_trend: ok({ days: [{ day: '2026-11-19', runs: 4, passed: 3, pass_rate: 0.75 }, { day: '2026-11-18', runs: 2, pass_rate: null }] }),
      coverage: ok({ builds: [{ started_at: '2026-11-19T02:00:00Z', lines_pct: 81.5 }] }),
      flaky_files: ok({ files: [{ path: 'ci/test/a.test.mjs', flaky_commits: 2 }] }),
    },
  });
  assert.deepEqual(view.tests.rows.map((r) => [r.day, r.pass_pct, r.passed]), [['2026-11-18', null, null], ['2026-11-19', 75, 3]], 'oldest first; no pass rate is unknown, never 0%');
  assert.deepEqual(view.coverage.rows, [{ day: '2026-11-19T02:00:00Z', branch: null, lines: 81.5, branches: null }]);
  assert.deepEqual([view.flaky.rows[0].suite, view.flaky.rows[0].commits, view.flaky.read], [null, 2, '2026-11-19T06:00:00Z']);
  assert.deepEqual([view.scorecard.ok, view.scorecard.error], [false, 'not fetched (press Full)']);
});

// protects: a manual tail step with no id, kind or words, or a train with no version or close-out, breaking the Tails tab
test("tailsView: a step's listing items, its words, and a train's version from the snapshot when the depot has none", () => {
  const status = ok({ status: { trains: [{ train: 7, version: '0.7.0', state: 'arrived', cars: [] }] } });
  const depot = ok({
    trains: [
      { train: 8, depot: 'open', version: '0.8.0', short_name: 'Eight', kind: 'standard', closeout: { issue: 99, holds: ['99:1 "the words" open', 'a hold of its own'] }, manual: { open: [{ step_id: '99:1', what: '99:1 "the words"', kind: 'migration' }], unread: [{ step_id: '99:2' }] } },
      { train: 7, depot: 'open', manual: { open: [{ what: 'a step with no id' }] } },
      { train: 6, depot: 'closed', manual: { open: [{ what: 'not shown' }] } },
    ],
  });
  const todo = { sections: [{ label: 'next', items: [
    { id: 'a', title: 'A', done: false, md: 'the tail of #7 waits' },
    { id: 'b', title: 'B', done: false, md: 'run 99:1 by hand' },
    { id: 'c', title: 'C', done: true, md: '99:1 done' },
  ] }] };
  const view = tailsView({ calls: { status, depot } }, undefined, todo);
  assert.deepEqual(view.trains.map((t) => [t.n, t.version, t.name, t.closeout, t.holds]), [[7, '0.7.0', '', null, []], [8, '0.8.0', 'Eight', 99, ['a hold of its own']]]);
  const [seven, eight] = view.trains;
  assert.deepEqual(seven.steps.map((s) => [s.id, s.kind, s.md, s.todo.map((i) => i.id)]), [[null, null, 'a step with no id', ['a']]], "an item naming the train's tail lists its step");
  assert.deepEqual(eight.steps.map((s) => [s.id, s.part, s.md, s.listed, s.todo.map((i) => i.id)]), [['99:1', 'open', 'the words', true, ['b']], ['99:2', 'unread', '', false, []]], 'an item ticked done lists nothing');
  assert.deepEqual([view.steps, view.unlisted], [3, 1]);
});

// protects: a Quality row of a train the snapshot no longer carries, shown with a made-up version or state
test("qualityView: a board train off the snapshot keeps the board's state, with no version or name", () => {
  const view = qualityView({
    calls: {
      board: ok({ trains: [{ train: 50, state: 'arrived', cars: [] }, { train: 51, state: 'closed', cars: [] }, { train: 52, cars: [] }] }),
      status: ok({ status: { trains: [{ train: 51, version: '0.5.1', short_name: 'Fifty-one', state: 'running' }, { train: 52 }] } }),
    },
  });
  assert.deepEqual(view.trains.map((t) => [t.n, t.version, t.name, t.state]), [[51, '0.5.1', 'Fifty-one', 'running'], [52, null, '', null], [50, null, '', 'arrived']], 'a train of no known state is not finished: before the finished ones (#1864)');
});

// protects: a known-issue event with no reviewer or a detail in another shape, read as a finding it is not
test("knownOf: each filed known issue's reviewer, finding, severity and issue; a field it does not carry is null", () => {
  const events = [
    { stage: 'known_issue_filed', reviewer: 'kimi_agentic', detail: 'P2 · C3 · filed as #77', at: '2026-11-19T01:00:00Z' },
    { stage: 'known_issue_filed' },
    { stage: 'review_posted', reviewer: 'sonnet' },
  ];
  assert.deepEqual(knownOf({ events }), [
    { reviewer: 'kimi', finding: 'C3', severity: 'P2', issue: 77, at: '2026-11-19T01:00:00Z' },
    { reviewer: null, finding: null, severity: null, issue: null, at: null },
  ]);
  assert.deepEqual(knownOf({}), []);
});

// protects: health findings or checks missing a field shown as made-up values, or a failed read shown as quiet
test('allViews health: a failed read with no error, and findings and checks with only what the tool gave', () => {
  assert.equal(allViews({ calls: {} }).health, null, 'never read');
  assert.deepEqual(allViews({ calls: { health: { ok: false } } }).health, { ok: false, error: null, read_at: null });
  assert.deepEqual(allViews({ calls: { health: ok({}) } }).health, { ok: true, findings: [], amber: [], closed: [], elsewhere: { amber: 0, info: 0 }, checked: [], read_at: null });
  const health = ok({ findings: [{ id: 'f1', signal: 'heartbeat', severity: 'red', what: 'no heartbeat' }], checked: [{ signal: 'usage' }] });
  assert.deepEqual(allViews({ health_at: '2026-11-19T06:00:00Z', calls: { health } }).health, {
    ok: true,
    findings: [{ id: 'f1', signal: 'heartbeat', severity: 'red', what: 'no heartbeat', since: null, link: null }],
    amber: [],
    closed: [],
    elsewhere: { amber: 0, info: 0 },
    checked: [{ signal: 'usage', ok: null, why: '', applies: true }],
    read_at: '2026-11-19T06:00:00Z',
  });
});

const views = allViews(raw);
const texts = (health) => healthLines(health).map((r) => r.text ?? r.md);
const TABLE = new Proxy({}, { get: (_, type) => (props) => ({ type, props }) });
const words = (n) => (n == null || typeof n !== 'object' ? (n == null ? [] : [String(n)]) : Array.isArray(n) ? n.flatMap(words) : [...(n.props?.text != null ? [n.props.text] : []), ...words(n.props?.children)]);
const paneOf = (line) => words(trainPane({ plugin: { root: '/plugin' } }, TABLE, { views: { ...views, line, triage: [] }, cols: 120, now: Date.parse(raw.fetched_at), error: null, hub: hubView(), links: linksView() }));

// protects: the train pane's health lines saying all quiet when health was never read, failed, or found something
test("healthLines: the health line as the page's, unread, failed, red findings, or all quiet with what was not read", () => {
  assert.match(texts(null)[0], /^Health not read yet/);
  assert.equal(texts({ ok: false, error: 'the journal is down' })[0], 'Health could not be read: the journal is down');
  const found = texts({ ok: true, findings: [{ severity: 'red', what: 'no heartbeat', since: null, link: 'not a link' }, { severity: 'red', what: 'coverage late', since: '2026-11-19T06:00:00Z', link: 'https://example.com/run' }], checked: [] });
  assert.deepEqual(found.slice(0, 2).map((t) => t.replace(/\d\d:\d\d/, 'HH:MM')), ['🔴 no heartbeat · since unknown', '🔴 coverage late · since HH:MM · [open](https://example.com/run)']);
  const quiet = texts({ ok: true, findings: [], checked: [{ signal: 'heartbeat', ok: true }, { signal: 'usage', ok: null }], read_at: '2026-11-19T06:00:00Z' });
  assert.match(quiet[0], /^✓ all quiet · checked heartbeat · not read: usage · \d\d:\d\d$/);
  assert.equal(texts({ ok: true, findings: [], checked: [{ signal: 'usage' }], read_at: null })[0], '✓ all quiet · checked nothing · not read: usage');
  for (const h of [null, { ok: false, error: 'x' }, { ok: true, findings: [], checked: [] }]) assert.equal(texts(h).length, 2, 'two lines, always');
});

// protects: the pane's head and queue lines when the status failed, nothing runs, or a waiting train is held
test("trainPane: no name falls back to the repository, then the system's; a failed status, nothing formed, and who holds a queued train", () => {
  const meta = { ...views.line.meta, system_name: null, status_error: 'the snapshot is unreadable' };
  const line = { ...views.line, meta, running: [], next: [], arrived: [], manual: [], signal: { ...views.line.signal, dispatch: [{ train: 9, waits_for: 8, says: 'waits for #8', holds: '#5', unread: 2 }, { train: 10, waits_for: 9, says: 'waits for #9' }] } };
  const rows = paneOf(line);
  assert.equal(rows[0], '🚅 example-org/example-product');
  for (const want of [' IDLE ', 'No train is formed, riding or arrived.', 'The status could not be read: the snapshot is unreadable', 'Then #9: waits for #8, held by #5, 2 unread', 'Then #10: waits for #9']) assert.ok(rows.includes(want), want);
  assert.equal(paneOf({ ...line, meta: { ...meta, repo: null } })[0], '🚅 Rational Trains');
});
