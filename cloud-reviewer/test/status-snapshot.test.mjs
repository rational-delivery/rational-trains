// Imported first: the made-up names, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { ID_OF, manualStepRow, trainEventRow, trainInputRow, trainStateRow } from '../../quality/journal.mjs';
import { closeOutStates, manualOf, planRoster, readManual, UNRECORDED } from '../../quality/project-fields.mjs';
import { changedOf, DIFF_PRS_PER_READ, ingestInputs, readRoad, valuesOf } from '../../train/ingest.mjs';
import { codexOf, postedOf, reviewsFromInputs, reviewValues } from '../../train/status/closeout-reviews.mjs';
import { diffFromInputs, diffValues } from '../../train/status/diff-inputs.mjs';
import { carFigure, diffOf } from '../../train/watch/train-railgun.mjs';
import { closeOutCell, trainReviewsLine } from '../../train/watch/train-status-brief.mjs';
import { holdsOf } from '../../train/close-out-close.mjs';
import { build, criticalPath, FILE, gather, goBoxesOf, INPUTS_FILE, INPUTS_READ, inputsOf, readInbox, statusSql, tailOf, writeSnapshot } from '../../train/snapshot.mjs';
import { ranPath } from '../../train/status/ran-path.mjs';
import { localFacts } from '../../train/status/local-facts.mjs';
import { HELD_MS } from '../../train/status/writer.mjs';
import { loadSpend, projectOf, readTrain, saveSpend } from '../../train/watch/train-cost.mjs';
import { conductorsDir } from '../../lib/files.mjs';
import { entryPrice, usageEntry } from '../../quality/sessions.mjs';
import { reservesOf, settingsOf } from '../../train/settings.mjs';
import { stepStates, strip } from '../../train/watch/train-closeout.mjs';
import { linesOf } from '../../train/watch/trains-line.mjs';
import { validate, validateSnapshot, snapshotSchema } from '../../lib/status-schema.mjs';
import { heartbeatFile, lanesFile } from '../../train/beat-file.mjs';
import { progressOf } from '../../train/status/progress.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';
import { OLD_PRODUCT_LABEL } from '../../lib/product.mjs';
import { restTrains } from '../../ci/test/fixtures/rest-trains.mjs';

const AT = '2026-11-10T10:00:00.000Z';
const LATER = '2026-11-10T11:00:00.000Z';
const NOW = '2026-11-10T12:00:00.000Z';
const HEAD = 'a'.repeat(40);
const tmp = (/** @type {string} */ name) => fs.mkdtempSync(path.join(os.tmpdir(), `status-833-${name}-`));
const TEMPLATE = fs.readFileSync(path.join(productRoot(), '.github/ISSUE_TEMPLATE/train-close-out.md'), 'utf8');
const CLOSE_OUT = TEMPLATE.replace('- [ ] **0. Mobile', '- [x] **0. Mobile').replace('- [ ] **3. Migrations, by hand, never in auto mode:**', '- [x] **3. Migrations, by hand, never in auto mode:** not needed');

const trains = [
  trainStateRow({ train: 860, state: 'closed', version: '0.8.6', source: 't', recordedAt: '2026-10-01T00:00:00Z' }),
  trainStateRow({ train: 870, state: 'arrived', version: '0.8.7', source: 't', recordedAt: '2026-10-02T00:00:00Z' }),
  trainStateRow({ train: 870, state: 'closed', version: '0.8.7', source: 't', recordedAt: '2026-10-03T00:00:00Z' }),
  trainStateRow({ train: 880, state: 'arrived', version: '0.8.8', shortName: 'Older', source: 't', recordedAt: '2026-10-04T00:00:00Z' }),
  trainStateRow({ train: 890, state: 'arrived', version: '0.8.9', shortName: 'Last', source: 't', recordedAt: '2026-10-05T00:00:00Z' }),
  trainStateRow({ train: 900, state: 'running', version: '0.9.0', shortName: 'Status', source: 't', recordedAt: AT }),
  trainStateRow({ train: 910, state: 'draft', version: '0.9.1', shortName: 'Unstarted', source: 't', recordedAt: AT }),
];

/** readManual()'s own readings, through manualOf, the reading it returns. */
const tails = {
  880: manualOf({ body: 'b', cars: [{ number: 885, title: 'Turn it on (manual)', open: false }], migrations: [{ file: '20261101000000_add_x.sql', applied: false }], functions: [{ name: 'fn-a', deployed: false }], steps: [{ stepId: '880:m1', title: 'Flip the flag', status: 'open' }, { stepId: '880:m2', title: null, status: 'done' }], recorded: true, state: 'arrived' }),
  890: manualOf({ body: 'b', cars: [], migrations: null, functions: [], steps: [], recorded: true, state: 'arrived' }),
  870: manualOf({ body: '**Manual:** apply the cron by hand.', cars: [], migrations: [], functions: [], steps: [], recorded: false, state: 'closed' }),
  860: manualOf({ body: '', cars: [], migrations: [], functions: [], steps: [], recorded: true, state: 'closed' }),
};
const steps = [manualStepRow({ train: 880, step: '880:m1', status: 'open', title: 'Flip the flag', source: 't', recordedAt: AT }), manualStepRow({ train: 880, step: '880:m2', status: 'done', source: 't', recordedAt: AT })];

const issueGh = (/** @type {string[]} */ args) => (args[0] === 'issue' ? JSON.stringify([{ number: 895, title: 'Close-out: train #880', body: CLOSE_OUT, state: 'OPEN' }]) : '');
const plan = (/** @type {[number, number[]][]} */ rows) => rows.map(([car, depends]) => ({ car, title: `Car ${car}`, depends }));
const first = [
  { train: 900, go: [{ name: 'Authority', ticked: true }], weekly: 'default', tails: [], cars: [{ issue: 904, lines: { size: 'large' } }, { issue: 905, lines: { size: 'small' } }], roster: plan([[901, []], [902, [901]], [903, [902]], [904, [903]], [905, [904]]]), closeout: undefined },
  { train: 910, go: [{ name: 'Lanes: 3', ticked: true }, { name: 'Models', ticked: false }], weekly: 'default', tails: [], roster: plan([[911, []], [912, [911]]]) },
  { train: 880, manual: tails[880], closeout: closeOutStates({ gh: issueGh }).get(880), subs: [885], retrospective: true, release: { main: '0.8.8', heading: true } },
  { train: 890, subs: [], retrospective: false, release: { main: null, heading: false } },
  { train: 890, go: [], weekly: 'default', tails: [], roster: [], manual: tails[890], closeout: null },
  { train: 870, manual: tails[870], closeout: null },
  { train: 860, manual: tails[860] },
];
// The unstarted train's plan changes: 912 no longer waits for 911, a new 913 waits for 912; 905 leaves the running train.
const second = first.map((t) => (t.train === 910 ? { ...t, roster: plan([[911, []], [912, []], [913, [912]]]) } : t.train === 900 ? { ...t, cars: t.cars?.slice(0, 1), roster: t.roster?.slice(0, 4) } : t));
const tick1 = valuesOf(first);
const seen = Object.fromEntries(tick1.map((v) => [`${v.train}|${v.input}`, v.value]));
const inputRows = [...tick1.map((v) => trainInputRow({ ...v, saidAt: AT })), ...changedOf(valuesOf(second), seen).map((v) => trainInputRow({ ...v, saidAt: LATER }))];

const car = (/** @type {number} */ pr, /** @type {number} */ issue, /** @type {string} */ state, /** @type {string} */ opened, /** @type {Record<string, any>} */ more = {}) => ({ pr, recorded_at: opened, source: 'sync', car_issue: issue, train_issue: 900, state, opened_at: opened, ...more });
const cost = (/** @type {number} */ pr, /** @type {string} */ api) => ({ pr, recorded_at: LATER, source: 'project-fields', car_issue: 901, review_cost_usd: '0.400', test_cost_usd: '0.100', session_cost_usd: (Number(api) - 0.5).toFixed(3), api_price_usd: api, human_hours: 1.5 });
const base = `1902:handed_back:${HEAD}:f00d`;
const ROWS = {
  trains,
  cars: [car(1899, 901, 'CLOSED', '2026-11-08T00:00:00Z'), car(1901, 901, 'MERGED', '2026-11-09T00:00:00Z', { merged_at: '2026-11-09T06:00:00Z' }),car(1902, 902, 'OPEN', AT, { set_max_code_lines: 600, branch: 'feat/902-b' })],
  review_runs: [
    { pr: 1902, head: HEAD, reviewer: 'sonnet', recorded_at: AT, source: 'car-report', round: 1, gate: 'PASS', verified_real: 1 },
    { pr: 1902, head: HEAD, reviewer: 'gemini', recorded_at: AT, source: 'car-report', round: 1, gate: 'FAIL (2 unquoted)', verified_real: 0 },
    { pr: 1902, head: 'b'.repeat(40), reviewer: 'sonnet', recorded_at: LATER, source: 'car-report', round: 2, gate: 'PASS', verified_real: 0 },
  ],
  test_runs: [{ run_id: 'r1', recorded_at: AT, source: 'wrapper', started_at: AT, pr: 1902, verdict: 'PASSED', from_summary: true }],
  // Car 901's older PR has no session tokens: the sum is unknown, never a part of it.
  car_costs: [cost(1899, '1.000'), { ...cost(1901, '2.000'), session_input_tokens: 10, session_cache_write_tokens: 20, session_cache_read_tokens: 30, session_output_tokens: 40 }],
  manual_steps: steps,
  gate_runs: [
    { run_id: 'g1', recorded_at: AT, source: 'gate', train_issue: 900, car_issue: 903, verdict: 'GO' },
    { run_id: 'g2', recorded_at: LATER, source: 'gate', train_issue: 900, car_issue: 904, verdict: 'WAIT', reason: 'the 5-hour window has 8% left' },
  ],
  car_events: [
    { event_id: base, recorded_at: AT, source: 'car-result', ts: AT, stage: 'handed_back', pr: 1902, detail: 'ready' },
    { event_id: `${base}:refused:1`, recorded_at: AT, source: 'car-result', ts: AT, stage: 'handed_back', pr: 1902, detail: 'git push --force' },
    { event_id: 'r0:tests_end', recorded_at: AT, source: 'wrapper', ts: AT, stage: 'tests_end', pr: null, branch: 'feat/902-b', detail: 'PASSED' },
    { event_id: '903:status_in_progress', recorded_at: AT, source: 'board', ts: AT, stage: 'status_in_progress', pr: null, detail: '#903' },
  ],
  train_inputs: inputRows,
  // A restart's start is newer: the roles are its own.
  train_events: [
    trainEventRow({ train: 900, stage: 'roles_asked', key: '2026-11-10T09:00:00.000Z', ts: '2026-11-10T09:00:00.000Z', detail: 'conductor claude-opus-5-4 high developers claude-sonnet-5-5 high', source: 'dispatcher', recordedAt: '2026-11-10T09:00:00.000Z' }),
    trainEventRow({ train: 900, stage: 'roles_asked', key: AT, ts: AT, detail: 'conductor claude-opus-5-5 xhigh developers claude-sonnet-5-5 high', source: 'dispatcher', recordedAt: AT }),
    trainEventRow({ train: 900, stage: 'permission_refused', key: 'x', ts: LATER, detail: 'conductor a b developers c d', source: 'dispatcher', recordedAt: LATER }),
  ],
};
const INBOX = [
  { event_id: `1902:handed_back:${HEAD}:beef`, ts: LATER, stage: 'handed_back', pr: 1902, detail: 'ready' },
  { event_id: `1902:handed_back:${HEAD}:beef:refused:1`, ts: LATER, stage: 'handed_back', pr: 1902, detail: 'rm -rf node_modules' },
];
const mine = (/** @type {Record<string, any>[]} */ rows) => rows.map((r) => ({ ...r, repo: REPO }));
const sqlite = () => fixtureJournal({ rows: Object.fromEntries(Object.entries(ROWS).map(([t, rows]) => [t, mine(rows)])) });

/** BigQuery as its REST answer gives the views: strings, an older car_costs with no token columns, train_inputs folded to the newest. */
function bigquery() {
  const s = (/** @type {Record<string, any>} */ r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v == null ? null : String(v)]));
  const newest = new Map(inputRows.map((r) => [`${r.train_issue}|${r.input}`, r]));
  const arrived = new Map(trains.filter((r) => r.state === 'arrived').map((r) => [r.train_issue, r.recorded_at]));
  const latest = new Map(trains.map((r) => [r.train_issue, r]));
  const tables = {
    trains_latest: [...latest.values()].map((r) => ({ train_issue: r.train_issue, state: r.state, state_at: r.recorded_at, kind: r.kind, short_name: r.short_name, version: r.version, arrived_at: arrived.get(r.train_issue) ?? null })),
    train_inputs: [...newest.values()],
    cars_latest: ROWS.cars,
    review_runs_latest: ROWS.review_runs,
    test_runs_latest: ROWS.test_runs,
    car_costs_latest: ROWS.car_costs.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !k.startsWith('session_') || k === 'session_cost_usd'))),
    manual_steps_latest: steps,
    gate_runs_latest: ROWS.gate_runs,
    car_events: ROWS.car_events,
    train_events_latest: ROWS.train_events.filter((r) => r.stage === 'roles_asked'),
    car_events_latest: ROWS.car_events.map((e) => ({ ...e, pr: e.pr ?? ROWS.cars.find((c) => 'branch' in c && c.branch === e.branch)?.pr ?? null })),
  };
  /** @type {string[]} */
  const asked = [];
  const queryImpl = async (/** @type {any} */ sql) => {
    const text = typeof sql === 'string' ? sql : sql.bigquery;
    asked.push(text);
    const table = /** @type {keyof typeof tables} */ (/FROM `\{\{project\}\}\.\{\{dataset\}\}\.(\w+)`/.exec(text)?.[1]);
    return tables[table].map(s);
  };
  return { queryImpl, asked };
}

const fixed = (/** @type {string} */ dir) => ({ dir, now: () => new Date(NOW), versionsImpl: () => null, closeoutImpl: () => null, cfg: () => ({ repo: REPO, deployment: null }), inboxImpl: async () => INBOX, labelImpl: () => 'example-product', machineImpl: async () => null });
const statusFrom = async (/** @type {(sql: any) => Promise<any[]>} */ queryImpl) => {
  const dir = tmp('lanes');
  fs.writeFileSync(lanesFile(900, dir), JSON.stringify({ 2: 903 }));
  const { rows, state } = await gather({ by: 'heartbeat', train: 900, queryImpl, ...fixed(dir) });
  return build(rows, state);
};

// protects: a builder whose status reads one store otherwise than the other, or drops the unstarted train's changed plan
test('#833 the builder fills cars, waiting and costs from the journal, the same from SQLite and from BigQuery', async () => {
  const fx = sqlite();
  const lite = await statusFrom((sql) => Promise.resolve(fx.query(sql)));
  fx.close();
  const big = await statusFrom(bigquery().queryImpl);
  assert.deepEqual(validateSnapshot(lite), []);
  assert.deepEqual(lite.status.trains, big.status.trains);
  assert.deepEqual([lite.status.waiting, lite.status.costs], [big.status.waiting, big.status.costs]);
  const s = lite.status;
  assert.deepEqual(s.trains.map((/** @type {any} */ t) => [t.train, t.state]), [[900, 'running'], [910, 'draft'], [890, 'arrived'], [870, 'closed'], [880, 'arrived']], 'the road, then an older arrival and a closed train still owing its tail; never #860');
  const running = s.trains[0];
  assert.deepEqual(running.cars.map((/** @type {any} */ c) => [c.car, c.place, c.state, c.pr, c.lane]), [[901, 1, 'merged', 1901, null], [902, 2, 'ready', 1902, null], [903, 3, 'working', null, '2'], [904, 4, 'planned', null, null]]);
  assert.deepEqual(running.critical_path, [902, 903, 904]);
  assert.deepEqual([running.critical_path_ran, running.cars[0].first_opened_at, running.cars[0].opened_at, running.cars[0].merged_at, running.cars[1].merged_at], [null, '2026-11-08T00:00:00.000Z', '2026-11-09T00:00:00.000Z', '2026-11-09T06:00:00.000Z', null], '#1264: no ran path while a car is open');
  const second = running.cars[1];
  assert.deepEqual(second.review, { rounds: 2, verdicts: [{ round: 1, reviewer: 'gemini', gate: 'FAIL (2 unquoted)', kept: null, real: 0, false: null, failed: 'error' }, { round: 1, reviewer: 'sonnet', gate: 'PASS', kept: null, real: 1, false: null, failed: null }, { round: 2, reviewer: 'sonnet', gate: 'PASS', kept: null, real: 0, false: null, failed: null }] });
  assert.deepEqual([second.tests, second.size, second.hand_back.refused], [{ verdict: 'PASSED', at: AT, total: null, passed: null, skipped: null }, { said: null, max_code_lines: 600 }, ['rm -rf node_modules']], "the inbox's newer hand-back over the journal's");
  assert.ok(!s.waiting.some((/** @type {any} */ w) => w.kind === 'refused'), '#994: a refusal on a ready hand-back stays on the car and never waits');
  assert.ok(second.events.some((/** @type {any} */ e) => e.stage === 'tests_end'), '#907 C9: a run before its PR, by its branch');
  assert.deepEqual(running.cars[2].moments, [{ stage: 'status_in_progress', at: AT }], '#907 C10: GO of a car with no PR');
  assert.deepEqual(running.cars[3].size, { said: 'large', max_code_lines: null });
  assert.deepEqual(running.gate, { verdict: 'WAIT', reason: 'the 5-hour window has 8% left', car: 904, at: LATER });
  assert.deepEqual(running.roles, { at: AT, conductor: { model: 'claude-opus-5-5', effort: 'xhigh' }, developers: { model: 'claude-sonnet-5-5', effort: 'high' }, executor: null, helpers: null }, '#1106: the newest start, its stage alone');
  const unstarted = s.trains[1];
  assert.deepEqual(unstarted.cars.map((/** @type {any} */ c) => [c.car, c.state, c.title, c.depends]), [[911, 'planned', 'Car 911', []], [912, 'planned', 'Car 912', []], [913, 'planned', 'Car 913', [912]]]);
  assert.deepEqual([unstarted.critical_path, unstarted.manual, unstarted.closeout, unstarted.roles], [[912, 913], null, null, null]);
  assert.deepEqual([unstarted.go, unstarted.go_boxes], ['x-', [{ name: 'Lanes: 3', ticked: true }, { name: 'Models', ticked: false }]], '#1263: the unticked box by name, the go string as it was');
  assert.deepEqual(s.waiting, [
    { kind: 'gate', train: 900, car: 904, what: 'the 5-hour window has 8% left', since: LATER },
    { kind: 'go', train: 910, car: null, what: '1 of 2 go boxes unticked', since: AT },
    { kind: 'manual', train: 870, car: null, what: 'line: apply the cron by hand', since: AT },
    { kind: 'manual', train: 880, car: null, what: 'step: 880:m1 "Flip the flag"', since: AT, step_id: '880:m1', step_kind: null, title: 'Flip the flag', blocks: null },
    { kind: 'manual', train: 880, car: null, what: 'migration: 20261101000000_add_x.sql', since: AT },
    { kind: 'manual', train: 880, car: null, what: 'function: fn-a', since: AT },
  ]);
  assert.deepEqual(s.costs.cars, [{ train: 900, car: 901, usd: 3, review_usd: 0.8, test_usd: 0.2, session_usd: 2, human_hours: 3, tokens: { input: null, cache_write: null, cache_read: null, output: null } }, { train: 900, car: 902, usd: null, review_usd: null, test_usd: null, session_usd: null, human_hours: null, tokens: { input: null, cache_write: null, cache_read: null, output: null } }]);
  assert.deepEqual(s.costs.trains[0], { train: 900, usd: 3, review_usd: 0.8, test_usd: 0.2, session_usd: 2, human_hours: 3, unpriced: [902] });
  assert.deepEqual(s.trains.map((/** @type {any} */ t) => t.cost), s.costs.trains, '#1262: each train its cost inline');
  assert.deepEqual(s.deployment, { repo: REPO, deployment: null, product_label: 'example-product', system_name: null, versions: null });
  assert.deepEqual([s.sources.journal.ok, s.sources.journal.age_s, s.sources.inbox.ok, s.sources.inputs.ok], [true, 0, true, false]);
});

// protects: the snapshot's manual tail drifting from readManual() before #837 switches the depot to it
test("#833 the manual tail reads as readManual() does, an older train's open tail and an unread part kept apart", async () => {
  const fx = sqlite();
  const s = (await statusFrom((sql) => Promise.resolve(fx.query(sql)))).status;
  fx.close();
  const plain = (/** @type {{ manual: boolean | null, open: any[], done: any[], unread: string[] }} */ m) => {
    const order = ['line', 'step', 'car', 'migration', 'function'];
    const by = (/** @type {any} */ a, /** @type {any} */ b) => order.indexOf(a.rule) - order.indexOf(b.rule) || a.what.localeCompare(b.what);
    return { state: m.manual === true ? 'open' : m.manual === false ? 'done' : 'unread', open: m.open.map(({ rule, what }) => ({ rule, what })).sort(by), done: m.done.map(({ rule, what }) => ({ rule, what })).sort(by), unread: [...m.unread].sort() };
  };
  const rules = (/** @type {any[]} */ xs) => xs.map(({ rule, what }) => ({ rule, what }));
  for (const n of [880, 890, 870]) {
    const { state, open, done, unread } = s.trains.find((/** @type {any} */ t) => t.train === n).manual;
    assert.deepEqual({ state, open: rules(open), done: rules(done), unread }, plain(tails[/** @type {880 | 890 | 870} */ (n)]), `#${n}`);
  }
  assert.deepEqual(s.trains.find((/** @type {any} */ t) => t.train === 880).manual.open.find((/** @type {any} */ x) => x.rule === 'step'), { rule: 'step', what: '880:m1 "Flip the flag"', step_id: '880:m1', kind: null, blocks: null }, '#1113: a journal step as manual_steps_latest has it');
  assert.equal(s.trains.find((/** @type {any} */ t) => t.train === 890).manual.state, 'unread', 'a ledger not read is unread, never done');
});

// protects: the close-out strip losing a step's state, or reading an unread close-out as none filed
test('#833 the close-out: every step the strip shows, an unread one apart from none filed', async () => {
  const fx = sqlite();
  const s = (await statusFrom((sql) => Promise.resolve(fx.query(sql)))).status;
  fx.close();
  const of = (/** @type {number} */ n) => s.trains.find((/** @type {any} */ t) => t.train === n).closeout;
  assert.deepEqual([of(880).state, of(880).issue], ['filed', 895]);
  assert.deepEqual(strip(of(880).steps), strip(stepStates(CLOSE_OUT)));
  assert.deepEqual(of(880).steps, stepStates(CLOSE_OUT));
  const journal = steps.map((r) => ({ stepId: r.step_id, train: r.train_issue, status: r.status, issue: null, ordinal: null, title: r.title ?? null, kind: null }));
  assert.deepEqual(of(880).holds, holdsOf({ row: /** @type {any} */ ({ state: 'arrived' }), body: CLOSE_OUT, steps: /** @type {any} */ (journal) }), "#1113: the closer's own holds, from the template's every box");
  const none = { issue: null, steps: null, boxes: null, holds: null };
  assert.deepEqual([of(890), of(900)], [{ state: 'none', ...none }, { state: 'unread', ...none }]);
  assert.deepEqual(of(870), { state: 'none', ...none }, '#907 C5: a closed train found by its tail has its own inputs read');
  const ride = (/** @type {number} */ n) => s.trains.find((/** @type {any} */ t) => t.train === n).ride;
  const unread = { closed_sub_issues: null, closeout_reviews: null };
  assert.deepEqual(ride(880), { sub_issues: [885], closeout_open: true, retrospective: true, release: { main: '0.8.8', heading: true }, ...unread }, '#1111: the ride facts the station read');
  assert.deepEqual(ride(890), { sub_issues: [], closeout_open: null, retrospective: false, release: { main: null, heading: false }, ...unread }, '#1111: none filed, no sub-issue, main unreadable');
  assert.deepEqual(ride(900), { sub_issues: null, closeout_open: null, retrospective: null, release: null, ...unread }, '#1111: unread is null, never false');
});

// protects: the builder reaching the tracker, by its CLI or its host's API, on any write
test('#833 writing the snapshot calls no gh and fetches no GitHub URL', async () => {
  const dir = tmp('nogh');
  const bin = tmp('bin');
  const calls = path.join(bin, 'calls');
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\necho "$@" >> '${calls}'\n`, { mode: 0o755 });
  /** @type {string[]} */
  const urls = [];
  const [path0, fetch0] = [process.env.PATH, globalThis.fetch];
  process.env.PATH = bin;
  globalThis.fetch = /** @type {typeof fetch} */ (async (url) => (urls.push(String(url)), new Response('', { status: 500 })));
  const fx = sqlite();
  try {
    const home = tmp('nogh-home');
    const machineImpl = (/** @type {any} */ o) => localFacts({ ...o, env: { HOME: home, PATH: bin }, cacheFile: path.join(home, 'spend.json') });
    const out = await writeSnapshot({ by: 'reader', train: 900, env: { RT_INBOX: 'folder:/nowhere' }, warn: () => {}, queryImpl: (sql) => Promise.resolve(fx.query(sql)), ...fixed(dir), inboxImpl: async () => [], machineImpl });
    assert.equal(out.local, path.join(dir, FILE));
  } finally {
    fx.close();
    [process.env.PATH, globalThis.fetch] = [path0, fetch0];
  }
  assert.equal(fs.existsSync(calls), false, 'no gh process');
  assert.deepEqual(urls.filter((u) => /github/i.test(u)), []);
  const text = fs.readFileSync(path.join(systemRoot(), 'train/snapshot.mjs'), 'utf8');
  assert.doesNotMatch(text, /\bgh(Text|Now|-bounded)?\b|from '[^']*\/(board|signal|ingest|project-fields|gh)\.mjs'/, 'no tracker reader imported');
  assert.deepEqual(validateSnapshot(JSON.parse(fs.readFileSync(path.join(dir, FILE), 'utf8'))), []);
});

// protects: schema 1's readers breaking while schema 2 grows beside them, and a contract that names a host
test('#833 schema 2: validated, every field traced, neutral names, and schema 1 read as before', async () => {
  const fx = sqlite();
  const snap = await statusFrom((sql) => Promise.resolve(fx.query(sql)));
  fx.close();
  const { status, ...one } = snap;
  assert.deepEqual(linesOf([one], new Date(NOW)), [], '#1644: the line reads schema 2 alone');
  assert.match(linesOf([snap], new Date(NOW))[0].line, /^🚅 #900 /);
  assert.deepEqual(Object.keys(one), ['schema', 'at', 'by', 'writer', 'repo', 'deployment', 'journal', 'trains', 'queue', 'signal', 'last_tick', 'lanes', 'beats', 'account', 'versions', 'closeout_reviewers']);
  assert.deepEqual(one.trains[0], { train: 900, state: 'running', state_at: AT, arrived_at: null, kind: null, short_name: 'Status', version: '0.9.0', go: null }, 'schema 1 takes its go from the station file alone, as before');
  const schema = snapshotSchema();
  const names = JSON.stringify(schema.$defs.status) + JSON.stringify(Object.keys(status));
  assert.doesNotMatch(names.replace(/"description":"[^"]*"/g, ''), new RegExp(`\\b(claude|github|anthropic|${OLD_PRODUCT_LABEL})\\b`, 'i'), 'no host and no product in the contract');
  for (const def of ['train', 'car', 'tail', 'closeout', 'waiting', 'car_cost']) {
    for (const [k, p] of Object.entries(schema.$defs[def].properties)) assert.ok(p.description || p.$ref || ['lanes', 'review', 'tests', 'hand_back', 'gate', 'size', 'open', 'done', 'issue', 'train', 'car', 'what', 'since'].includes(k), `${def}.${k}: its source`);
  }
  assert.match(validate({ ...snap, status: { ...status, extra: 1 } }).join('\n'), /\$\.status\.extra: not in the contract/);
  assert.match(validate({ ...snap, status: { ...status, trains: [{ ...status.trains[0], state: 'moving' }] } }).join('\n'), /\$\.status\.trains\[0\]\.state: "moving", not one of/);
  assert.match(validate({ ...snap, schema: 1 }).join('\n'), /\$\.schema: 1 is below 2/);
});

/** A stand-in `gh` that answers the board with these trains, each with no sub-issue. @param {(string | number)[][]} road */
const roadGh = (road) => (/** @type {string[]} */ args) => {
  const q = args.find((a) => a.startsWith('query=')) ?? '';
  if (/subIssues/.test(q) && /issue\(number/.test(q)) return JSON.stringify({ data: { repository: { issue: { subIssues: { nodes: [] } } } } });
  // #2216: readAll over REST.
  return restTrains({ board: road.map(([n, state, v]) => ({ number: n, title: `Autopilot train: #${n}`, body: `**Kind:** standard\n**Version:** ${v}.\n**State:** ${state}.\n`, state: 'OPEN', projectItems: { nodes: [] }, subIssues: { nodes: [] } })) })(args) ?? '{}';
};

// protects: the tick acquiring an off-road arrival's tail, or a long title making an id BigQuery refuses
test('#833 ingestion: the roster from the plan, every arrived train\'s tail off the road, ids within BigQuery\'s cap', async () => {
  const body = ['| # | car | depends on | touches |', '|---|---|---|---|', '| 1 | #901: First car (with #950) | — | a |', '| 2 | #902: Second | #901 (`lib/x.mjs`) | b |', '| 3 | #903 | #901, #902 | c |'].join('\n');
  assert.deepEqual(planRoster(body), [{ car: 901, title: 'First car', depends: [] }, { car: 902, title: 'Second', depends: [901] }, { car: 903, title: null, depends: [901, 902] }]);
  const gh = roadGh([[900, 'running', '0.9.0'], [890, 'arrived', '0.8.9'], [880, 'arrived', '0.8.8'], [870, 'closed', '0.8.7'], [860, 'closed', '0.8.6']]);
  /** @type {number[]} */
  const tailsRead = [];
  const got = await readRoad({ gh, board: 'PVT_test', kept: { '870|manual': 'open', '860|manual': 'done' }, token: () => 't', trainImpl: (n) => /** @type {any} */ ({ subIssues: [{ number: n + 1, title: `Car ${n + 1}`, open: true }], roster: [] }), manualImpl: async (n) => (tailsRead.push(n), tails[880]), closeOutsImpl: () => new Map([[880, { number: 895, steps: stepStates(CLOSE_OUT) }]]) });
  assert.deepEqual(got.map((t) => t.train), [900, 890, 880, 870], 'the road (900, the last arrival), then the older arrival and the closed train that still owes');
  assert.deepEqual(tailsRead, [890, 880, 870]);
  assert.deepEqual(got.map((t) => [t.train, t.closeout === undefined ? 'unread' : t.closeout === null ? 'none' : t.closeout.number]), [[900, 'none'], [890, 'none'], [880, 895], [870, 'none']]);
  assert.deepEqual(got[0].roster, [{ car: 901, title: 'Car 901', depends: [] }]);
  const values = valuesOf(got);
  assert.equal(values.filter((v) => v.train === 880 && v.input === 'go').length, 0, 'an off-road train says no go of its own');
  const long = trainInputRow({ train: 900, input: 'plan:901:title', value: 'x'.repeat(120), saidAt: AT });
  assert.ok(ID_OF.train_inputs(long).length <= 128);
  assert.equal(ID_OF.train_inputs(trainInputRow({ train: 900, input: 'go', value: 'x', saidAt: AT })), `900:go:x:${AT}`, 'a short id unchanged');
  assert.match(JSON.stringify(statusSql([])), /IN \(0\)/, 'no train: a list that matches none');
  assert.deepEqual(criticalPath([{ car: 1, depends: [2], state: 'planned' }, { car: 2, depends: [1], state: 'planned' }]).length, 2, 'a cycle ends');
});

// protects: ride_check reading facts the station never wrote, or the tick reading a finished fact on every tick (#1111)
test('#1111 ingestion: sub-issues, the close-out\'s state, the retrospective and main\'s release, each read until it is there', async () => {
  const gh = roadGh([[900, 'running', '0.9.0'], [890, 'arrived', '0.8.9'], [880, 'arrived', '0.8.8']]);
  /** @type {number[]} */
  const commented = [];
  /** @type {string[]} */
  const files = [];
  const got = await readRoad({
    gh, board: 'PVT_test',
    kept: { '890|retrospective': 'yes', '880|release': '0.8.8 heading' },
    token: () => 't',
    trainImpl: (n) => /** @type {any} */ ({ cars: [n + 1, n + 2], subIssues: [{ number: n + 1, title: 'a', open: true }, { number: n + 2, title: 'b', open: false }], roster: [] }),
    manualImpl: async () => tails[890],
    closeOutsImpl: () => new Map([[880, { number: 895, steps: {}, open: false }]]),
    commentsImpl: (n) => (commented.push(n), n === 880 ? [{ body: '## Retrospective: train #880' }] : [{ body: 'a note' }]),
    mainImpl: (file) => (files.push(file), file === 'VERSION' ? '0.8.9\n' : '# Changelog\n\n## 0.8.9 — 2026-10-05\n'),
  });
  assert.deepEqual(commented, [900, 880], 'a retrospective already read is not read again');
  assert.deepEqual(files, ['VERSION', 'CHANGELOG.md'], 'each file once a tick; none for a release already read');
  const ride = valuesOf(got).filter((v) => ['subs', 'closeout_state', 'retrospective', 'release'].includes(v.input)).map((v) => `${v.train} ${v.input} ${v.value}`);
  assert.deepEqual(ride, ['900 subs 901 902', '900 retrospective no', '900 release 0.8.9 none', '890 subs 891 892', '890 retrospective yes', '890 release 0.8.9 heading', '880 subs 881 882', '880 closeout_state closed', '880 retrospective yes', '880 release 0.8.8 heading']);
  const blip = await readRoad({ gh, board: 'PVT_test', token: () => 't', trainImpl: () => assert.fail('down'), manualImpl: async () => tails[890], closeOutsImpl: () => new Map(), commentsImpl: () => assert.fail('down'), mainImpl: () => assert.fail('down') });
  assert.deepEqual(valuesOf(blip).filter((v) => ['subs', 'retrospective', 'release'].includes(v.input)), [], 'what could not be read is not written');
});

// protects: a car priced on some of its PRs read as whole, and a tail read done though the station never read its Manual line
test("#833 round 1: a PR with no cost row leaves its car unpriced; the station's journal unread keeps the tail unread", async () => {
  const fx = sqlite();
  const s = (
    await statusFrom(async (sql) => {
      const rows = fx.query(sql);
      return JSON.stringify(sql).includes('car_costs_latest') ? rows.filter((r) => Number(r.pr) !== 1899) : rows;
    })
  ).status;
  fx.close();
  assert.deepEqual([s.costs.cars[0].car, s.costs.cars[0].usd, s.costs.cars[0].human_hours], [901, null, null]);
  assert.deepEqual(s.costs.trains[0], { train: 900, usd: null, review_usd: null, test_usd: null, session_usd: null, human_hours: null, unpriced: [901, 902] });
  const got = new Map([['manual', { value: 'unread', said_at: AT }], ['manual:unread:the journal', { value: 'unread', said_at: AT }]]);
  const tail = tailOf(got, [{ step_id: '880:m2', status: 'done', title: null }]);
  assert.deepEqual([tail.state, tail.unread, tail.done], ['unread', ['the journal'], [{ rule: 'step', what: '880:m2 "880:m2"', step_id: '880:m2', kind: null, blocks: null }]]);
});

// protects: a tick whose roster read failed forgetting the plan's lines, so a depends gone later is never said none (#907 C3)
test('#907 ingestion: a family not read this tick keeps its lines, and its later none is written', async () => {
  const file = path.join(tmp('c3'), 'train-inputs.json');
  /** @type {string[][]} */
  const ticks = [];
  const tick = (/** @type {any} */ roster) => ingestInputs({ read: () => [{ train: 920, go: [{ ticked: true }], weekly: 'default', tails: [], roster }], file, write: async (rows) => void ticks.push(rows.map((r) => `${r.input} ${r.value}`)), latest: async () => [], now: () => new Date(AT) });
  await tick(plan([[921, []], [922, [921]]]));
  await tick(null);
  await tick(plan([[921, []], [922, []]]));
  assert.ok(ticks[0].includes('plan:922:depends 921'));
  assert.deepEqual(ticks.at(-1), ['plan:922:depends none']);
});

// protects: a go box removed from the issue still read as there, or a go read before its boxes by name read as none unticked
test('#1263 the go boxes by name: a row per box on the first tick, a removed one none on the next', async () => {
  const file = path.join(tmp('go'), 'train-inputs.json');
  /** @type {Record<string, any>[]} */
  const rows = [];
  const tick = (/** @type {{ name: string, ticked: boolean }[]} */ go) => ingestInputs({ read: () => [{ train: 920, go, weekly: 'default', tails: [] }], file, write: async (r) => void rows.push(...r), latest: async () => [], now: () => new Date(AT) });
  await tick([{ name: 'Authority', ticked: true }, { name: 'Lanes: 3', ticked: false }]);
  assert.deepEqual(rows.map((r) => `${r.input} ${r.value}`), ['go x-', 'weekly_window default', 'go:Authority ticked', 'go:Lanes: 3 unticked']);
  await tick([{ name: 'Authority', ticked: true }]);
  assert.deepEqual(rows.slice(4).map((r) => `${r.input} ${r.value}`), ['go x', 'go:Lanes: 3 none']);
  const got = inputsOf(rows, JSON.parse(fs.readFileSync(file, 'utf8'))).get(920) ?? new Map();
  assert.deepEqual(goBoxesOf(got), [{ name: 'Authority', ticked: true }]);
  assert.equal(goBoxesOf(new Map([['go', { value: 'x-', said_at: AT }]])), null, 'a go the station has not yet written by name');
  assert.deepEqual(goBoxesOf(new Map([['go', { value: 'no section', said_at: AT }]])), []);
});

// protects: an owed step of a recorded train's Manual line leaving the depot's work list once the journal has the train (#907 L12)
test('#907 a recorded train whose Manual line names steps the journal lacks: its tail reads unread, its mark unmoved', async () => {
  const issue = { body: '**Manual:** Owner installs the backup cron.', subIssues: [] };
  const journal = { trains: new Map([[950, { train: 950, state: 'arrived', stateAt: AT, kind: null, shortName: 'X', version: '0.9.5' }]]), steps: new Map() };
  const reading = await readManual(950, { issue, journal, gh: () => '', queryImpl: async () => [] });
  assert.deepEqual([reading.manual, reading.unread], [false, [`${UNRECORDED}Owner installs the backup cron`]]);
  const rows = valuesOf([{ train: 950, manual: reading }]).map((v) => trainInputRow({ ...v, saidAt: AT }));
  const tail = tailOf(/** @type {any} */ (inputsOf(rows, null).get(950)), []);
  assert.deepEqual([tail.state, tail.unread], ['unread', [`${UNRECORDED}Owner installs the backup cron`]]);
});

// protects: a status line that shows stale status rows as current because the trains were read and the status rows were not (#907 C17)
test('#907 the status line ages its rows by the status rows\' journal read, not the trains\'', () => {
  const snap = { at: NOW, journal: { ok: true, read_at: NOW }, status: { trains: [{ train: 1, state: 'running', version: '0.1.0', cars: [{ state: 'working' }] }], sources: { journal: { ok: false, read_at: AT, error: 'x' } } } };
  assert.deepEqual(linesOf([snap], new Date(NOW)).map((r) => [r.line, r.blink]), [['⚠ 🚅 #1 v0.1.0 ▱▱▱▱▱▱ 0/1', null]]);
});

// protects: a hand-back file that failed to read counted as read, so its car's block is pushed as cleared (#1000 C4)
test('#1000 a hand-back that cannot be read leaves the inbox unread and clears no block', async () => {
  const { decide, memoryOf } = await import('../../train/notify-decisions.mjs');
  const { NotJson } = await import('../../lib/inbox.mjs');
  const blocked = { kind: 'car-result', rows: { car_events: [{ event_id: `1902:handed_back:${HEAD}:dead`, ts: LATER, stage: 'handed_back', pr: 1902, detail: 'blocked: tests red' }] } };
  /** @param {(name: string) => Promise<unknown>} read */
  const box = (read) => () => /** @type {any} */ ({ list: async () => ['car-result.a.json', 'car-result.b.json'], read });
  const fx = sqlite();
  const status = async (/** @type {(name: string) => Promise<unknown>} */ read) => {
    const dir = tmp('c4');
    const { rows, state } = await gather({ by: 'heartbeat', train: 900, queryImpl: (sql) => Promise.resolve(fx.query(sql)), ...fixed(dir), inboxImpl: () => readInbox({ box: box(read) }) });
    return build(rows, state);
  };
  const read = await status(async (name) => (name === 'car-result.a.json' ? blocked : null));
  const gone = await status(async (name) => (name === 'car-result.a.json' ? blocked : Promise.reject(new NotJson('x'))));
  const failed = await status(async (name) => (name === 'car-result.a.json' ? Promise.reject(Object.assign(new Error('EIO: i/o error'), { code: 'EIO' })) : null));
  fx.close();
  const stop = { kind: 'blocked', train: 900, car: 902, what: 'tests red', since: LATER };
  assert.deepEqual([read.status.sources.inbox.ok, gone.status.sources.inbox.ok], [true, true], 'a file claimed meanwhile, or not JSON, is a normal miss');
  assert.ok(read.status.waiting.some((/** @type {any} */ w) => w.kind === 'blocked') && gone.status.waiting.some((/** @type {any} */ w) => w.kind === 'blocked'));
  assert.deepEqual([failed.status.sources.inbox.ok, failed.status.sources.inbox.error], [false, 'EIO: i/o error']);
  const dir = tmp('c4-told');
  const sent = [];
  decide(read, { dir, send: (m) => (sent.push(m), true) });
  decide(failed, { dir, send: (m) => (sent.push(m), true) });
  assert.ok(!sent.some((m) => m.startsWith('✅')), sent.join('\n'));
  assert.deepEqual(Object.values(memoryOf(dir).told).find((/** @type {any} */ w) => w.kind === 'blocked'), stop);
});

// protects: a car stopped without a refused command never waiting, a worked-around refusal waiting, or one wait per refusal (#994)
test('#994 a hand-back waits only when it stopped its car, once per car', async () => {
  const { waitOfHand } = await import('../../train/snapshot.mjs');
  const hand = (/** @type {string} */ status, /** @type {string[]} */ refused, block = null) => ({ at: 'T', status, block, refused });
  assert.equal(waitOfHand(hand('ready', ['git -C x commit']), 'ready', 961, 934), null, 'worked around: no wait');
  assert.equal(waitOfHand(hand('blocked', ['a'], 'b'), 'merged', 961, 934), null, 'merged: no wait');
  assert.deepEqual(waitOfHand(hand('blocked', [], 'tests red'), 'blocked', 961, 936), { kind: 'blocked', train: 961, car: 936, what: 'tests red', since: 'T' });
  assert.deepEqual(waitOfHand(hand('blocked', ['one', 'two'], 'refused'), 'blocked', 961, 936), { kind: 'refused', train: 961, car: 936, what: 'one', since: 'T' });
  assert.equal(waitOfHand(null, 'working', 961, 936), null);
});

// protects: a step's new fields on a wait read as a new wait, so every owner told before is pushed again (#1262)
test('#1262 a manual wait carries its journal step; a memory told before the fields sends nothing new and clears nothing', async () => {
  const { decide } = await import('../../train/notify-decisions.mjs');
  const fx = sqlite();
  const snap = await statusFrom((sql) => Promise.resolve(fx.query(sql)));
  fx.close();
  const step = snap.status.waiting.find((/** @type {any} */ w) => w.step_id);
  assert.deepEqual([step.what, step.step_id, step.step_kind, step.title, step.blocks], ['step: 880:m1 "Flip the flag"', '880:m1', null, 'Flip the flag', null]);
  const older = snap.status.waiting.map(({ step_id, step_kind, title, blocks, ...w }) => w);
  const dir = tmp('told-1262');
  /** @type {string[]} */
  const [before, after] = [[], []];
  decide({ ...snap, status: { ...snap.status, waiting: older } }, { dir, send: (m) => (before.push(m), true) });
  decide(snap, { dir, send: (m) => (after.push(m), true) });
  assert.ok(before.length > 0);
  assert.deepEqual(after, []);
});

// protects: the snapshot's hold data drifting from the closer's words, or a hold dropped from the data (#1262)
test("#1262 hold items: the closer's texts byte-equal, in its order, each with its box or journal step", async () => {
  const { closeOutHoldItems, closeOutHolds } = await import('../../train/holds.mjs');
  const held = [
    { stepId: '880:m1', train: 880, status: 'open', title: 'Flip the flag', kind: 'decision' },
    { stepId: '881:m1', train: 880, status: 'open', issue: 881, ordinal: 1, title: 'Deploy', kind: 'cloud_deploy' },
  ];
  const o = { state: 'running', boxes: { count: 3, open: ['2b', '3'] }, steps: held };
  const items = closeOutHoldItems(o);
  assert.deepEqual(items.map((h) => h.text), closeOutHolds(o));
  assert.deepEqual(items.map((h) => [h.hold, h.box, h.step_id, h.title, h.kind, h.text]), [
    ['train', null, null, null, null, 'its train is running'],
    ['box', '2b', null, null, null, 'step 2b open'],
    ['box', '3', null, null, null, 'step 3 open'],
    ['step_open', null, '880:m1', 'Flip the flag', 'decision', '880:m1 "Flip the flag" open'],
    ['step_open', null, '881:m1', 'Deploy', 'cloud_deploy', '7.1 "Deploy" open'],
    ['step_kind', null, '881:m1', 'Deploy', 'cloud_deploy', '7.1 "Deploy" is of kind cloud_deploy, outside the allowed kinds'],
  ]);
  assert.deepEqual(closeOutHoldItems({ state: 'arrived', boxes: null, steps: null }).map((h) => h.hold), ['boxes_unread', 'steps_unread']);
  assert.deepEqual(closeOutHoldItems({ state: 'arrived', boxes: { count: 0, open: [] }, steps: [] }).map((h) => h.hold), ['no_boxes']);
  const fx = sqlite();
  const s = (await statusFrom((sql) => Promise.resolve(fx.query(sql)))).status;
  fx.close();
  const closeout = s.trains.find((/** @type {any} */ t) => t.train === 880).closeout;
  assert.ok(closeout.hold_items.length > 0);
  assert.deepEqual(closeout.hold_items.map((/** @type {any} */ h) => h.text), closeout.holds);
});

// protects: a header that names the system otherwise than the factory's own rule (#1262)
test("#1262 the snapshot's system name: RT_SYSTEM_NAME, else the deployment's name, else the repository's", async () => {
  const fx = sqlite();
  const nameOf = async (/** @type {Record<string, any>} */ c) => {
    const { rows, state } = await gather({ by: 'reader', queryImpl: (sql) => Promise.resolve(fx.query(sql)), ...fixed(tmp('name')), cfg: () => ({ repo: REPO, deployment: null, ...c }) });
    return build(rows, state).status.deployment.system_name;
  };
  const got = [await nameOf({ systemName: 'Example Trains', deployment: 'rides', repoName: 'repo' }), await nameOf({ deployment: 'rides', repoName: 'repo' }), await nameOf({ repoName: 'repo' }), await nameOf({})];
  fx.close();
  assert.deepEqual(got, ['Example Trains', 'rides', 'repo', null]);
});

// protects: a release PR read as a car, or a car's state on the board otherwise than in the snapshot (#1262)
test('#1262 one car state: a release PR under the train is in no car list, path or cost; the board reads the snapshot\'s state', async () => {
  const { readBoard } = await import('../../train/status/board-view.mjs');
  const release = {
    ...ROWS,
    cars: [...ROWS.cars, car(1990, 900, 'OPEN', LATER, { branch: 'feat/900-release' }), car(1991, 901, 'OPEN', LATER, { branch: 'train/0.9.0' })],
    car_costs: [...ROWS.car_costs, { ...cost(1990, '5.000'), car_issue: 900 }, cost(1991, '7.000')],
  };
  const fx = fixtureJournal({ rows: Object.fromEntries(Object.entries(release).map(([t, rows]) => [t, mine(rows)])) });
  const snap = await statusFrom((sql) => Promise.resolve(fx.query(sql)));
  const running = snap.status.trains[0];
  assert.deepEqual(validateSnapshot(snap), []);
  assert.deepEqual(running.cars.map((/** @type {any} */ c) => [c.car, c.state, c.pr]), [[901, 'merged', 1901], [902, 'ready', 1902], [903, 'working', null], [904, 'planned', null]]);
  assert.deepEqual(running.critical_path, [902, 903, 904]);
  assert.deepEqual(snap.status.costs.cars.map((/** @type {any} */ c) => [c.car, c.usd]), [[901, 3], [902, null]]);
  const board = await readBoard({ askAll: async (reads) => ({ journal: { read: reads.map(([view]) => view) }, rows: reads.map(([, sql]) => fx.query(sql)) }), train: 900, status: snap.status, why: null });
  fx.close();
  const cars = board.trains[0].cars;
  assert.deepEqual(cars.map((/** @type {any} */ c) => [c.car, c.state]), running.cars.map((/** @type {any} */ c) => [c.car, c.state]), 'the lane of #903 and the hand-back of #902 read alike');
});

/** Trains #1192 and #1174 as the journal had them: car, depends, its last GO before its first PR, that PR's opening, its merge. */
const RAN_1192 = [
  [1176, [], '11-16 17:30:23', '11-16 18:39:40', '11-16 19:56:08'],
  [1177, [], '11-16 17:32:13', '11-16 18:00:38', '11-16 19:03:16'],
  [1178, [1176], '11-16 20:02:39', '11-16 20:33:39', '11-16 21:22:23'],
  [1180, [1178], '11-16 22:19:30', '11-16 22:35:04', '11-16 23:17:27'],
  [1179, [1180, 1178], '11-16 23:23:40', '11-16 23:49:42', '11-17 00:43:35'],
  [1190, [1179], '11-17 00:49:13', '11-17 01:17:40', '11-17 02:11:40'],
  [1181, [1190, 1178], '11-17 02:17:22', '11-17 02:30:11', '11-17 02:43:07'],
  [1183, [1181], '11-17 02:48:33', '11-17 03:01:34', '11-17 03:09:24'],
  [1187, [1183], '11-17 03:15:22', '11-17 03:30:56', '11-17 03:44:14'],
  [1182, [], '11-16 19:10:00', '11-16 19:38:20', '11-16 22:44:48'],
  [1095, [], '11-16 17:33:30', '11-16 18:19:13', '11-17 00:17:23'],
  [1189, [1095], '11-17 00:21:32', '11-17 00:52:08', '11-17 01:45:21'],
  [1191, [1176, 1177, 1178, 1180, 1179, 1190, 1181, 1183, 1187, 1182, 1095, 1189], '11-17 03:49:47', '11-17 04:43:52', '11-17 05:01:36'],
  [1226, [], '11-16 21:28:31', '11-16 21:55:43', '11-16 22:13:01'],
  [1228, [], '11-16 22:51:14', '11-16 23:04:36', '11-16 23:41:10'],
  [1227, [], '11-16 23:45:31', '11-17 00:06:38', '11-17 00:56:55'],
  [1247, [], '11-17 05:41:56', '11-17 10:54:23', '11-17 11:36:27'],
  [1248, [], '11-17 05:43:17', '11-17 06:01:23', '11-17 11:19:30'],
  [1249, [], '11-17 05:44:37', '11-17 05:58:23', '11-17 10:51:05'],
];
const RAN_1174 = [
  [1164, [], '11-15 19:52:30', '11-15 20:42:09', '11-15 21:12:46'],
  [1165, [1164], '11-15 22:39:13', '11-16 00:02:00', '11-16 01:51:03'],
  [1166, [1165], '11-16 01:56:51', '11-16 02:48:34', '11-16 04:16:08'],
  [1167, [1164], '11-15 21:18:46', '11-15 22:04:19', '11-16 00:16:24'],
  [1168, [1167], '11-16 00:22:19', '11-16 00:54:22', '11-16 02:37:13'],
  [1169, [1167], '11-16 01:10:56', '11-16 01:36:25', '11-16 03:29:31'],
  [1170, [], '11-15 19:55:11', '11-15 20:24:07', '11-15 22:32:38'],
  [1171, [], '11-15 19:57:39', '11-15 20:59:43', '11-15 23:21:58'],
  [1172, [], '11-16 05:04:38', '11-16 05:43:07', '11-16 06:59:42'],
  [1185, [], '11-15 23:27:35', '11-15 23:53:17', '11-16 01:05:16'],
  [1188, [], '11-16 02:41:51', '11-16 03:36:49', '11-16 04:57:48'],
  [1186, [], '11-16 03:36:09', '11-16 04:00:18', '11-16 06:13:12'],
  [1184, [], '11-16 04:20:49', '11-16 05:06:20', '11-16 07:49:28'],
  [1094, [1184], '11-16 07:55:28', '11-16 08:40:29', '11-16 09:25:17'],
  [1173, [1164, 1165, 1166, 1167, 1168, 1169, 1170, 1171, 1172, 1185, 1188, 1186, 1184, 1094], '11-16 09:31:41', '11-16 11:02:25', '11-16 12:52:07'],
  [1217, [1173], '11-16 13:32:32', '11-16 14:32:33', '11-16 15:22:03'],
];
const at26 = (/** @type {string} */ s) => `2026-${s.replace(' ', 'T')}.000Z`;
/** @param {any[][]} rows a GO after the first PR's opening is never its GO */
const ranCars = (rows) => rows.map(([n, depends, go, opened, merged]) => ({ car: n, depends, state: 'merged', moments: [{ stage: 'status_in_progress', at: at26(go) }, { stage: 'status_in_progress', at: at26(merged) }], first_opened_at: at26(opened), merged_at: at26(merged) }));

// protects: an arrived train with no critical path, or one taken through a dependency that did not merge last (#1264)
test('#1264 the critical path as it ran: #1192 and #1174 as the Factory Center verified them', () => {
  assert.deepEqual(ranPath(ranCars(RAN_1192)), [1176, 1178, 1180, 1179, 1190, 1181, 1183, 1187, 1191], 'three late close-out cars with no dependency do not beat it');
  assert.deepEqual(ranPath(ranCars(RAN_1174)), [1184, 1094, 1173, 1217]);
  const [a, b] = ranCars(RAN_1174.slice(0, 2));
  assert.equal(ranPath([a, { ...b, state: 'review', merged_at: null }]), null, 'a car still open');
  assert.equal(ranPath([a, { ...b, state: 'closed', merged_at: null }]), null, 'a closed car is in no chain, and one car is no chain (#1380)');
  assert.equal(ranPath([{ ...a, state: 'closed', merged_at: null }]), null, 'none merged');
  assert.ok(Array.isArray(ranPath([{ ...a, depends: [1165] }, { ...b, depends: [1164] }])), 'a cycle ends');
});

// protects: a station that reads every tick and changes nothing shown as stale, or its file's write shown as its read (#1264)
test("#1264 the inputs' read stamp: a fresh read_at, an old changed_at, no key in the inputs map", async () => {
  const dir = tmp('stamp');
  const file = path.join(dir, INPUTS_FILE);
  const tick = (/** @type {string} */ now) => ingestInputs({ read: () => [{ train: 900, go: [{ name: 'Authority', ticked: true }], weekly: 'default', tails: [] }], file, write: async () => {}, latest: async () => [], now: () => new Date(now) });
  await tick(AT);
  fs.utimesSync(file, new Date(AT), new Date(AT));
  const kept = fs.readFileSync(file, 'utf8');
  await tick(NOW);
  assert.equal(fs.readFileSync(file, 'utf8'), kept);
  assert.ok(!kept.includes('read'), 'the stamp is no input: the map is compared whole');
  assert.equal(fs.readFileSync(path.join(dir, INPUTS_READ), 'utf8').trim(), NOW);
  const fx = sqlite();
  const { rows, state } = await gather({ by: 'reader', queryImpl: (sql) => Promise.resolve(fx.query(sql)), ...fixed(dir) });
  fx.close();
  assert.deepEqual(build(rows, state).status.sources.inputs, { ok: true, read_at: NOW, age_s: 0, error: null, changed_at: AT });
  fs.rmSync(path.join(dir, INPUTS_READ));
  const { rows: r2, state: s2 } = await gather({ by: 'reader', queryImpl: async () => { throw new Error('down'); }, ...fixed(dir) });
  assert.deepEqual(build(r2, s2).status.sources.inputs, { ok: false, read_at: null, age_s: null, error: 'no read stamp yet: the station writes one after its next whole read', changed_at: AT });
});

// protects: a reader of the dispatcher's lag guessing its shape, or a lag written as a string (#1264)
test("#1264 the versions are typed: the dispatcher's lag an integer or null", async () => {
  const versions = { rt: '0.9.0', main: { version: '0.9.0', sha: 'd3c67d7e' }, dispatcher: { installed: true, version: '0.8.9', behind: 3, movedAt: AT, endedAt: null, minutes: [4, 24, 44] }, train: { number: 900, version: '0.9.0', mark: '🚅' } };
  const fx = sqlite();
  const { rows, state } = await gather({ by: 'reader', queryImpl: (sql) => Promise.resolve(fx.query(sql)), ...fixed(tmp('versions')), versionsImpl: () => versions });
  fx.close();
  const snap = build(rows, state);
  assert.deepEqual(validateSnapshot(snap), []);
  assert.match(snap.status.deployment.versions.line, /dispatcher 0\.8\.9: 3 behind/);
  const lag = (/** @type {unknown} */ behind) => validate({ ...snap, status: { ...snap.status, deployment: { ...snap.status.deployment, versions: { ...versions, line: 'x', dispatcher: { ...versions.dispatcher, behind } } } } });
  assert.deepEqual(lag(null), []);
  assert.match(lag('3').join('\n'), /\$\.status\.deployment\.versions\.dispatcher\.behind: string, not integer or null/);
  assert.match(validate({ ...snap, status: { ...snap.status, deployment: { ...snap.status.deployment, versions: { installed: false } } } }).join('\n'), /versions\.dispatcher: missing/);
});

const said = (/** @type {Record<string, any>} */ o) => `${JSON.stringify(o)}\n`;
const reply = (/** @type {string} */ id, /** @type {number} */ output) => said({ type: 'assistant', requestId: id, message: { id, model: 'claude-opus-5-5', usage: { input_tokens: output ? 100 : 0, cache_read_input_tokens: output ? 1000 : 0, output_tokens: output } } });
/** A HOME whose projects hold train 900's conductor transcript. */
function conductorHome() {
  const home = tmp('home');
  const projects = path.join(home, '.claude', 'projects');
  const places = [path.join(conductorsDir(home, null), '900')];
  fs.mkdirSync(path.join(projects, projectOf(places[0])), { recursive: true });
  const file = path.join(projects, projectOf(places[0]), 's.jsonl');
  fs.writeFileSync(file, said({ type: 'user', message: { content: 'стартуй #900' } }));
  return { home, projects, places, file, cacheFile: path.join(home, 'spend.json') };
}

// protects: a streamed request counted twice, its first all-zero line swallowing it, or an older line lowering the sums (#1265)
test('#1265 the spend across ticks: one request, its greatest usage, read on from the saved offsets', async () => {
  const w = conductorHome();
  const tick = async () => {
    const cache = loadSpend(w.cacheFile);
    const { t } = await readTrain(cache, 900, { projects: w.projects, places: w.places, now: Date.now() });
    saveSpend(w.cacheFile, cache, [900]);
    return /** @type {any} */ (t).tot;
  };
  fs.appendFileSync(w.file, reply('A', 0));
  assert.equal((await tick()).req, 0, 'an all-zero first line is no request yet');
  fs.appendFileSync(w.file, reply('A', 10));
  assert.deepEqual([(await tick()).req, (await tick()).out], [1, 10]);
  fs.appendFileSync(w.file, reply('A', 30));
  const grown = await tick();
  fs.appendFileSync(w.file, reply('A', 20) + reply('B', 5));
  const after = await tick();
  const priced = (/** @type {number} */ out) => /** @type {number} */ (entryPrice(/** @type {any} */ (usageEntry(JSON.parse(reply('A', out))))));
  assert.deepEqual([grown.req, grown.out, grown.read], [1, 30, 1000], 'grown, not counted again');
  assert.ok(Math.abs(grown.usd - priced(30)) < 1e-9);
  assert.deepEqual([after.req, after.out], [2, 35], 'the older line of A lowers nothing');
  assert.ok(Math.abs(after.usd - priced(30) - priced(5)) < 1e-9);
});

// protects: a tick that reads the whole transcript again, so its time grows with the train (#1265)
test("#1265 a tick's read does not grow with the transcript: only the bytes added since", async () => {
  const w = conductorHome();
  const pad = 'x'.repeat(200);
  fs.appendFileSync(w.file, Array.from({ length: 30_000 }, (_, i) => reply(`r${i}`, 1).replace('"type"', `"pad":"${pad}","type"`)).join(''));
  const cache = loadSpend(w.cacheFile);
  const cold = await readTrain(cache, 900, { projects: w.projects, places: w.places });
  assert.equal(cold.bytes, fs.statSync(w.file).size, 'the first read takes the whole file, in chunks');
  saveSpend(w.cacheFile, cache, [900]);
  const line = reply('last', 7);
  fs.appendFileSync(w.file, `${line}{"partial`);
  const again = loadSpend(w.cacheFile);
  const warm = await readTrain(again, 900, { projects: w.projects, places: w.places });
  assert.equal(warm.bytes, Buffer.byteLength(line), 'only the new whole line');
  assert.equal(/** @type {any} */ (warm.t).tot.req, 30_001);
});

const tmuxAt = (/** @type {string} */ dir, /** @type {number} */ at) => {
  const bin = path.join(dir, 'tmux');
  fs.writeFileSync(bin, `#!/bin/sh\ncase "$*" in\n  *has-session*) exit 0 ;;\n  *list-windows*) echo "${at} 0" ;;\nesac\n`, { mode: 0o755 });
  return bin;
};

// protects: the windows, the pane or the spend missing on one of the snapshot's two paths, or read as 0 elsewhere (#1265)
test('#1265 the machine facts on the conductor\'s machine, written and carried, and null with a reason elsewhere', async () => {
  const w = conductorHome();
  fs.appendFileSync(w.file, reply('A', 40));
  const usage = path.join(w.home, 'usage-cache.json');
  const readAt = Date.parse(NOW) / 1000 - 60;
  fs.writeFileSync(usage, JSON.stringify({ read_at: readAt, five_hour: { left: 42.5, resets_at: '2026-11-10T14:00:00Z' }, seven_day: { left: null, none: true } }));
  const env = { HOME: w.home, GATE_USAGE_CACHE: usage, DISPATCH_TMUX: tmuxAt(w.home, Date.parse(NOW) / 1000 - 120) };
  const dir = tmp('machine');
  fs.writeFileSync(lanesFile(900, dir), JSON.stringify({ 2: 903 }));
  const machineImpl = (/** @type {any} */ o) => localFacts({ ...o, env, cacheFile: w.cacheFile });
  const fx = sqlite();
  const written = await gather({ by: 'heartbeat', train: 900, queryImpl: (sql) => Promise.resolve(fx.query(sql)), ...fixed(dir), machineImpl });
  fx.close();
  const carried = await gather({ by: 'heartbeat', train: 900, queryImpl: async () => { throw new Error('down'); }, ...fixed(dir), machineImpl });
  const base = reservesOf(settingsOf(env)).reserve.value;
  for (const snap of [build(written.rows, written.state), build(carried.rows, carried.state)]) {
    assert.deepEqual(validateSnapshot(snap), []);
    const m = snap.status.machine;
    assert.deepEqual(m.windows, { account: 'main', read_at: new Date(readAt * 1000).toISOString(), five_hour: { left: 42.5, resets_at: '2026-11-10T14:00:00.000Z', none: false }, seven_day: { left: null, resets_at: null, none: true } });
    assert.deepEqual([m.reserves.five_hour, m.reserves.lanes], [base + 5, 1], 'the gate\'s count: 5 per running lane');
    assert.deepEqual(m.conductors.map((/** @type {any} */ c) => [c.train, c.active_at, c.attached, c.spend?.requests, c.spend?.tokens.output, c.spend_why]), [[900, '2026-11-10T11:58:00.000Z', false, 1, 40, null]]);
  }
  const elsewhere = await localFacts({ trains: [900], dir, env: { HOME: tmp('empty'), DISPATCH_TMUX: path.join(dir, 'no-tmux') }, cacheFile: path.join(dir, 'spend.json'), now: new Date(NOW) });
  assert.deepEqual([elsewhere.windows, elsewhere.conductors[0].active_at, elsewhere.conductors[0].spend], [null, null, null]);
  assert.match(String(elsewhere.windows_why), /no usage reading of account main on this machine/);
  assert.match(String(elsewhere.conductors[0].active_why), /tmux could not be asked/);
  assert.match(String(elsewhere.conductors[0].spend_why), /no transcript of the last 4 days here starts train #900/);
});

// protects: an older release's writer replacing a newer one's snapshot whole, so the Factory Center flips its name and usage (#1414)
test('#1414 a 0.7.32 snapshot outlives a stand-in older writer inside the window, and yields to it past', async () => {
  const dir = tmp('older');
  const fx = sqlite();
  const machine = { windows: null, windows_why: 'read on the conductor machine', reserves: null, reserves_why: 'the gate here', conductors: [] };
  const warned = /** @type {string[]} */ ([]);
  const at = (/** @type {number} */ ms) => ({ ...fixed(dir), now: () => new Date(Date.parse(NOW) + ms), queryImpl: (/** @type {any} */ sql) => Promise.resolve(fx.query(sql)), env: { RT_INBOX: 'folder:/nowhere' }, warn: (/** @type {string} */ l) => warned.push(l) });
  const newer = await writeSnapshot({ by: 'heartbeat', train: 900, ...at(0), cfg: () => ({ repo: REPO, deployment: null, systemName: 'Example Factory' }), machineImpl: async () => machine, writerImpl: () => ({ version: '0.7.32', sha: '66a8a445' }) });
  assert.equal(newer.local, path.join(dir, FILE));
  const before = fs.readFileSync(path.join(dir, FILE), 'utf8');
  const kept = JSON.parse(before);
  assert.deepEqual([kept.writer, kept.status.deployment.system_name, kept.status.machine.windows_why], [{ version: '0.7.32', sha: '66a8a445' }, 'Example Factory', 'read on the conductor machine']);

  const older = { by: /** @type {const} */ ('dispatcher'), writerImpl: () => ({ version: '0.7.31', sha: 'd3c67d7e' }), machineImpl: async () => null };
  const out = await writeSnapshot({ ...at(HELD_MS - 60_000), ...older, queryImpl: async () => assert.fail('a held writer reads no journal') });
  assert.deepEqual([out.local, out.errors], [null, []]);
  assert.match(String(out.skipped), /^the heartbeat's snapshot by Rational Trains 0\.7\.32, written 14 min ago, is newer than this writer's 0\.7\.31: not written$/);
  assert.deepEqual(warned.slice(-1), [out.skipped], 'said on stderr');
  assert.equal(fs.readFileSync(path.join(dir, FILE), 'utf8'), before, 'system_name and machine in place');

  const late = await writeSnapshot({ ...at(HELD_MS), ...older });
  assert.equal(late.local, path.join(dir, FILE), 'a newer writer silent past the window holds nothing');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, FILE), 'utf8')).writer, { version: '0.7.31', sha: 'd3c67d7e' });
  fx.close();
});

// protects: a reader's newer snapshot holding off the dispatcher's tick without end (#1499)
test('#1499 a reader\'s newer snapshot never holds a tick\'s write', async () => {
  const dir = tmp('reader-held');
  const fx = sqlite();
  const at = (/** @type {number} */ ms) => ({ ...fixed(dir), now: () => new Date(Date.parse(NOW) + ms), queryImpl: (/** @type {any} */ sql) => Promise.resolve(fx.query(sql)), env: { RT_INBOX: 'folder:/nowhere' }, warn: () => {}, machineImpl: async () => null });
  await writeSnapshot({ by: 'reader', train: 900, ...at(0), writerImpl: () => ({ version: '0.7.32', sha: '66a8a445' }) });
  const out = await writeSnapshot({ by: 'dispatcher', ...at(60_000), writerImpl: () => ({ version: '0.7.31', sha: 'd3c67d7e' }) });
  assert.deepEqual([out.local, out.skipped ?? null, JSON.parse(fs.readFileSync(path.join(dir, FILE), 'utf8')).by], [path.join(dir, FILE), null, 'dispatcher']);
  fx.close();
});

const REFORMAT = 'f'.repeat(40);
/** A PR as prFields' GraphQL answer has it. @param {number} number @param {{ state?: string, merged?: string | null, files?: { path: string, additions: number, deletions: number }[], total?: number, commits?: string[], commitTotal?: number }} [o] */
const prNode = (number, { state = 'OPEN', merged = null, files = [], total = files.length, commits = ['c'.repeat(40)], commitTotal = commits.length } = {}) => ({ number, state, createdAt: AT, mergedAt: merged, files: { totalCount: total, nodes: files }, commits: { totalCount: commitTotal, nodes: commits.map((oid) => ({ commit: { oid } })) } });
const NODES = {
  docs: prNode(1901, { state: 'MERGED', merged: LATER, files: [{ path: 'docs/designs/x.md', additions: 40, deletions: 2 }] }),
  reformatted: prNode(1903, { files: [{ path: 'train/x.mjs', additions: 300, deletions: 290 }], commits: ['c'.repeat(40), REFORMAT] }),
  truncated: prNode(1904, { files: [{ path: 'train/y.mjs', additions: 10, deletions: 1 }, { path: 'ci/test/y.test.mjs', additions: 5, deletions: 0 }], total: 140 }),
  unknownFormat: prNode(1905, { files: [{ path: 'train/z.mjs', additions: 7, deletions: 0 }], commitTotal: 130 }),
};
const REVIEWS = {
  codex: '### Codex train review: 3 PRs, abc1234\n\nKept findings: 3 (critical: 1) · dropped by the quote gate: 0 · 9s · ~$0.42 + 1 PR unpriced\n\n| PR | gate | kept | dropped |\n|---|---|---|---|\n| #1901 | `PASS` | 2 | 0 |\n| #1902 | empty answer | 0 | 0 |\n| #1903 | `PASS` | 1 | 0 |\n',
  claude: '### Claude train review (claude-opus-5-5, xhigh): 2 PRs, abc1234\n\nKept findings: 1 (critical: 0) · ~$0.50\n| #1901 | x | 1 |\n',
};
const NAMES3 = ['codex', 'deepseek', 'claude'];

// protects: a diff or a close-out review that reads otherwise once it went through train_inputs, so #1280 would change tw's cells
test('#1266 parity: each diff and close-out review reads back as diffOf and codexOf gave it', () => {
  const moments = { go: '2026-11-10T08:00:00.000Z', ready: null };
  assert.deepEqual([diffOf(NODES.reformatted, [REFORMAT]).format, diffOf(NODES.truncated, [REFORMAT]).partial, diffOf(NODES.unknownFormat, [REFORMAT]).format], [1, true, null], 'the fixtures are what they say');
  for (const [name, node] of Object.entries(NODES)) {
    const diff = /** @type {NonNullable<ReturnType<typeof diffOf>>} */ (diffOf(node, [REFORMAT]));
    const values = new Map(diffValues(diff));
    assert.ok([...values.values()].every((v) => v.length <= 120), `${name}: within a value's cut`);
    const back = diffFromInputs((i) => values.get(i) ?? null, node.number);
    assert.deepEqual(back, diff, name);
    assert.equal(carFigure({ diff: back, moments, now: NOW }).cell, carFigure({ diff, moments, now: NOW }).cell, name);
  }
  assert.equal(diffFromInputs(() => null, 1906), null, 'an unread PR is null, never an empty diff');

  const values = new Map(reviewValues(990, [REVIEWS.codex, "a person's note", '### DeepSeek train review\n\nit stopped', REVIEWS.claude]));
  const reviews = reviewsFromInputs((i) => values.get(i) ?? null, [...values.keys()]);
  assert.deepEqual(reviews?.reviewers.map((r) => [r.name, r.review]), [['codex', 'posted'], ['deepseek', 'unreadable'], ['claude', 'posted']]);
  const was = { codex: codexOf(REVIEWS.codex, 990), deepseek: null, claude: codexOf(REVIEWS.claude, 990) };
  const now = Object.fromEntries(NAMES3.map((n) => [n, postedOf(reviews, n)]));
  assert.deepEqual(now, was);
  assert.equal(trainReviewsLine(now), trainReviewsLine(was));
  for (const pr of [1901, 1902, 1903, 1907]) assert.equal(closeOutCell(now, pr), closeOutCell(was, pr), `#${pr}`);
  assert.equal(reviewsFromInputs(() => null, []), null, 'never read is null, never none posted');
});

// protects: status showing a car closed by hand as planned or worked on, or without the close-out's reviewers and the PRs' diffs
test('#1266 through the station: a hand-closed car closed, the close-out reviewers with their verdicts, each car PR its diff', async () => {
  const got = await readRoad({
    gh: roadGh([[900, 'running', '0.9.0']]),
    board: 'PVT_test',
    token: () => 't',
    trainImpl: () => /** @type {any} */ ({ cars: [901, 902, 903, 904], subIssues: [[901, false], [902, true], [903, false], [904, true]].map(([number, open]) => ({ number, title: 'x', open })), roster: [] }),
    manualImpl: async () => tails[890],
    closeOutsImpl: () => new Map([[900, { number: 990, steps: stepStates(CLOSE_OUT), open: true }]]),
    commentsImpl: () => [],
    mainImpl: () => assert.fail('down'),
    prsImpl: () => new Map([[900, [1901, 1902]]]),
    diffsImpl: (prs) => new Map(prs.filter((n) => n === 1901).map((n) => [n, /** @type {any} */ (diffOf(NODES.docs, []))])),
    reviewsImpl: () => [{ body: REVIEWS.codex }, { body: REVIEWS.claude }],
  });
  const station = valuesOf(got).filter((v) => /^(subs_closed|diff:|closeout_review)/.test(v.input)).map((v) => trainInputRow({ ...v, saidAt: LATER }));
  const fx = fixtureJournal({ rows: Object.fromEntries(Object.entries({ ...ROWS, train_inputs: [...inputRows, ...station] }).map(([t, rows]) => [t, mine(rows)])) });
  const snap = await statusFrom((sql) => Promise.resolve(fx.query(sql)));
  fx.close();
  assert.deepEqual(validateSnapshot(snap), []);
  const running = snap.status.trains[0];
  assert.deepEqual(running.cars.map((/** @type {any} */ c) => [c.car, c.state]), [[901, 'merged'], [902, 'ready'], [903, 'closed'], [904, 'planned']], "a merged car stays merged; a lane's car closed by hand is closed");
  assert.deepEqual(running.ride.closed_sub_issues, [901, 903]);
  assert.deepEqual(running.cars.map((/** @type {any} */ c) => c.diff), [diffOf(NODES.docs, []), null, null, null], 'an unread PR and a car with none are null');
  assert.deepEqual(Object.fromEntries(NAMES3.map((n) => [n, postedOf(running.ride.closeout_reviews, n)])), { codex: codexOf(REVIEWS.codex, 990), deepseek: null, claude: codexOf(REVIEWS.claude, 990) });
});

// protects: a tick whose GitHub reads grow with every car PR and close-out, or that reads a merged diff or a settled close-out again
test("#1266 a tick's GitHub reads: one per 25 unmerged car PRs, one per open close-out, none for what no longer moves", async () => {
  /** @type {string[]} */
  const calls = [];
  const road = roadGh([[900, 'running', '0.9.0'], [890, 'arrived', '0.8.9'], [880, 'arrived', '0.8.8']]);
  const gh = (/** @type {string[]} */ args) => {
    const q = args.find((a) => a.startsWith('query=')) ?? '';
    if (/pullRequest\(/.test(q)) return (calls.push('diffs'), JSON.stringify({ data: { repository: Object.fromEntries([...q.matchAll(/pr(\d+): pullRequest/g)].map((m) => [`pr${m[1]}`, prNode(Number(m[1]))])) } }));
    if (args[0] === 'issue' && args[1] === 'view') return (calls.push(`comments #${args[2]}`), JSON.stringify({ comments: [{ body: REVIEWS.codex }] }));
    calls.push('road');
    return road(args);
  };
  const open = Array.from({ length: 30 }, (_, i) => 2001 + i);
  const merged = diffValues(/** @type {any} */ (diffOf(prNode(1890, { state: 'MERGED', merged: AT }), [])));
  const kept = { ...Object.fromEntries(merged.map(([i, v]) => [`890|${i}`, v])), '880|closeout_reviews': '#885 closed' };
  const tick = async (/** @type {Map<number, number[]>} */ prs) => {
    calls.length = 0;
    const got = await readRoad({ gh, board: 'PVT_test', kept, token: () => 't', trainImpl: () => /** @type {any} */ ({ cars: [], subIssues: [], roster: [] }), manualImpl: async () => tails[890], closeOutsImpl: () => new Map([[890, { number: 895, steps: {}, open: true }], [880, { number: 885, steps: {}, open: false }]]), commentsImpl: () => [], mainImpl: () => assert.fail('down'), prsImpl: () => prs });
    return { got, road: calls.filter((c) => c === 'road').length, added: calls.filter((c) => c !== 'road') };
  };
  const busy = await tick(new Map([[900, open], [890, [1890]]]));
  assert.equal(Math.ceil(open.length / DIFF_PRS_PER_READ), 2);
  assert.deepEqual(busy.added, ['diffs', 'diffs', 'comments #895'], "30 unmerged PRs in two reads; the merged one and the read closed close-out in none");
  assert.deepEqual(valuesOf(busy.got).filter((v) => v.train === 890 && v.input.startsWith('diff:')).map((v) => [v.input, v.value]), merged, 'a merged diff kept is said again, so its kept value stays');
  assert.equal(valuesOf(busy.got).filter((v) => v.train === 900 && /^diff:\d+$/.test(v.input)).length, 30);
  const quiet = await tick(new Map([[890, [1890]]]));
  assert.deepEqual([quiet.added, quiet.road], [['comments #895'], busy.road], 'only the open close-out; the rest of the tick unchanged');
  kept['880|closeout_reviews'] = '#885';
  const closing = await tick(new Map());
  assert.deepEqual(closing.added, ['comments #895', 'comments #885'], 'a close-out read only while open is read once more after it closed');
  assert.equal(valuesOf(closing.got).find((v) => v.train === 880 && v.input === 'closeout_reviews')?.value, '#885 closed');
});

// protects: a carried train keeping the last read's progress, or none, after its beat moved or main reached its version (#1323)
test("#1323 progress on both paths: this write's beat, lanes and versions, a previous snapshot without it", async () => {
  const dir = tmp('progress');
  fs.writeFileSync(lanesFile(900, dir), JSON.stringify({ 2: 903 }));
  const versions = (/** @type {string} */ main) => () => ({ rt: null, main: { version: main, sha: 'abcd1234' }, dispatcher: { installed: false, version: null, behind: null }, train: null });
  const dots = (/** @type {any} */ t) => Object.fromEntries(t.progress.stages.map((/** @type {any} */ s) => [s.name, s.dots]));
  const fx = sqlite();
  const read = await gather({ by: 'heartbeat', train: 900, queryImpl: (sql) => Promise.resolve(fx.query(sql)), ...fixed(dir), versionsImpl: versions('0.8.9') });
  fx.close();
  const fresh = build(read.rows, read.state);
  assert.deepEqual(validateSnapshot(fresh), []);
  const was = fresh.status.trains[0];
  assert.deepEqual(was.progress, progressOf(was, { mainVersion: '0.8.9', now: NOW }));
  assert.deepEqual([dots(was).cars, dots(was).release], ['●◐○○', '○○'], 'a lane alone is no activity; main below the version');
  const previous = { ...fresh, status: { ...fresh.status, trains: fresh.status.trains.map((/** @type {any} */ { progress, ...t }) => t) } };
  fs.writeFileSync(path.join(dir, FILE), JSON.stringify(previous));
  fs.writeFileSync(heartbeatFile(900, dir), JSON.stringify({ at: NOW, line: 'x', order: [], inProgress: [{ car: 904, lane: '1', status: null }] }));
  const carried = await gather({ by: 'heartbeat', train: 900, queryImpl: async () => { throw new Error('down'); }, ...fixed(dir), versionsImpl: versions('0.9.0') });
  const snap = build(carried.rows, carried.state);
  assert.deepEqual([validateSnapshot(snap), snap.status.sources.journal.ok], [[], false]);
  const now = snap.status.trains[0];
  assert.deepEqual([dots(now).cars, dots(now).release], ['●◐○◐', '○●'], "the heartbeat's car running, main at the version: this write's, not the last read's");
  assert.ok(snap.status.trains.every((/** @type {any} */ t) => t.progress), 'every carried train counted');
});

// protects: a journal age taken from the read of an old copy, or a stale copy the snapshot never says is stale (#1336)
test("#1336 sources.journal: the age is the copy's synced_at, stale past the freshness limit, and a carried read keeps its copy's", async () => {
  const dir = tmp('fresh');
  const fx = sqlite();
  const minutes = (/** @type {number} */ m) => new Date(Date.parse(NOW) - m * 60_000).toISOString();
  const journalOf = async (/** @type {any} */ sync) => {
    const { rows, state } = await gather({ by: 'heartbeat', train: 900, queryImpl: (sql) => Promise.resolve(fx.query(sql)), ...fixed(dir), freshnessImpl: () => sync });
    const snap = build(rows, state);
    assert.deepEqual(validateSnapshot(snap), []);
    return snap;
  };
  const synced = await journalOf({ store: 'sqlite', synced_at: minutes(4), stale: false, why: null });
  assert.deepEqual(synced.status.sources.journal, { ok: true, read_at: NOW, age_s: 240, error: null, store: 'sqlite', synced_at: minutes(4), stale: false });
  const old = (await journalOf({ store: 'sqlite', synced_at: minutes(16), stale: true, why: 'old' })).status.sources.journal;
  assert.deepEqual([old.age_s, old.stale, old.read_at], [960, true, NOW], 'read now, sixteen minutes old');
  const [cloud, past] = [(await journalOf({ store: 'bigquery', synced_at: null, stale: false, why: 'no copy' })).status.sources.journal, (await journalOf({ store: 'bigquery', synced_at: minutes(60), stale: false, why: 'read from BigQuery' })).status.sources.journal];
  assert.deepEqual([cloud.age_s, cloud.store, cloud.stale, past.synced_at, past.age_s, past.stale], [0, 'bigquery', false, minutes(60), 0, false], '#1486: BigQuery past an hour-old copy is current');
  fx.close();
  fs.writeFileSync(path.join(dir, FILE), JSON.stringify(synced));
  const down = await gather({ by: 'heartbeat', train: 900, queryImpl: async () => { throw new Error('down'); }, ...fixed(dir), now: () => new Date(Date.parse(NOW) + 22 * 60_000), freshnessImpl: () => { throw new Error('read only after rows'); } });
  const carried = build(down.rows, down.state);
  assert.deepEqual(validateSnapshot(carried), []);
  const kept = carried.status.sources.journal;
  assert.deepEqual([kept.ok, kept.synced_at, kept.age_s, kept.stale], [false, minutes(4), 1560, true], "an unread journal keeps the last copy's synced_at, its age growing past the 15-minute pull's 25 (#2261)");
});

// protects: a copy freshness() read as stale turned fresh by a long tick's early start, and waits sent from it (#1444 C5)
test('#1444 sources.journal: a read freshness() called stale stays stale though the tick started 20 minutes before it', async () => {
  const fx = sqlite();
  const start = new Date(Date.parse(NOW) - 20 * 60_000).toISOString();
  const { rows, state } = await gather({ by: 'dispatcher', tick: { at: start, ok: true, line: 'a long tick' }, train: 900, queryImpl: (sql) => Promise.resolve(fx.query(sql)), ...fixed(tmp('long')), freshnessImpl: () => ({ store: 'sqlite', synced_at: new Date(Date.parse(start) - 5 * 60_000).toISOString(), stale: true, why: 'the local copy was last synced over 15 minutes ago' }) });
  fx.close();
  const journal = build(rows, state).status.sources.journal;
  assert.deepEqual([journal.age_s, journal.stale], [300, true]);
});
