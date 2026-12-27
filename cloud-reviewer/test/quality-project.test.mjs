import { test } from 'node:test';
import assert from 'node:assert/strict';
import { carFields, combineCars, mutationFor, missingFields, itemOf, itemState, valuesOf, same, projectFields, flakyRuns, testsPassedPct, FIELDS, BOARD } from '../../quality/project-fields.mjs';
import { query } from '../../quality/journal.mjs';
import { FIELD_IDS } from '../../lib/board-names.mjs';

const CAR = { pr: 549, car_issue: 488, version: '0.1.207', opened_at: '2026-10-07T08:50:47.000Z' };
const EVENTS = [
  { stage: 'pr_opened', ts: '2026-10-07T08:50:47.000Z' },
  { stage: 'live', ts: '2026-10-07T09:30:49.000Z', detail: 'acme-site' },
  { stage: 'live', ts: '2026-10-07T09:32:08.000Z', detail: 'acme-app' },
];
const REVIEWS = [
  { round: '1', reviewer: 'sonnet', verified_real: '3', verified_false: '0', cost_usd: '1.23' },
  { round: '2', reviewer: 'gemini', verified_real: '1', verified_false: '2', cost_usd: '0.849' },
];
const TESTS = [{ verdict: 'PASSED', cost_usd: '0.2' }, { verdict: 'FAILED', cost_usd: '0.25' }, { verdict: 'PASSED', cost_usd: '0.21' }];

// protects: a car's board fields come from its rows; a cost with an unknown part is left empty
test("a car's field values", () => {
  assert.deepEqual(carFields({ car: CAR, events: EVENTS, reviews: REVIEWS, tests: TESTS }), {
    Version: '0.1.207',
    'PR to live (min)': 41,
    Rounds: 2,
    'Test runs': 3,
    'Passed (%)': 67,
    'Tests passed (%)': null,
    'Flaky runs': 0,
    'Dev Time (min)': null,
    'Release Time (min)': null,
    'Findings real': 4,
    'Findings false': 2,
    'Cost (USD)': 2.74,
    'To Pay (USD)': 0,
    Live: '2026-10-07',
  });
  const unknownCost = carFields({ car: CAR, events: EVENTS, reviews: [{ ...REVIEWS[0], cost_usd: null }], tests: TESTS });
  assert.equal(unknownCost['Cost (USD)'], null);
  const untriaged = carFields({ car: CAR, events: EVENTS, reviews: [REVIEWS[0], { ...REVIEWS[1], verified_real: null, verified_false: null }], tests: TESTS });
  assert.deepEqual([untriaged['Findings real'], untriaged['Findings false']], [null, null]);
  const fresh = carFields({ car: { ...CAR, version: null }, events: [], reviews: [], tests: [] });
  assert.deepEqual([fresh['PR to live (min)'], fresh.Rounds, fresh['Passed (%)'], fresh['Findings real'], fresh.Live], [null, null, null, null, null]);
  // 23:30 UTC on 7 October is 8 October in Warsaw.
  assert.equal(carFields({ car: CAR, events: [{ stage: 'live', ts: '2026-10-07T23:30:00.000Z', detail: 'acme-app' }] }).Live, '2026-10-08');
});

test('one GraphQL request sets or clears each field', () => {
  const fieldIds = Object.fromEntries(Object.keys(FIELDS).map((name, i) => [name, `F${i}`]));
  const m = mutationFor({ projectId: 'P', itemId: 'I', fieldIds, values: { ...carFields({ car: CAR, events: EVENTS, reviews: REVIEWS, tests: TESTS }), 'Cost (USD)': null } });
  assert.match(m, /f0: updateProjectV2ItemFieldValue\(input: \{ projectId: "P", itemId: "I", fieldId: "F0", value: \{ text: "0\.1\.207" \} \}\)/);
  assert.match(m, /f1: updateProjectV2ItemFieldValue\(input: \{ [^}]*fieldId: "F1", value: \{ number: 41 \} \}\)/);
  assert.match(m, /f11: clearProjectV2ItemFieldValue\(input: \{ projectId: "P", itemId: "I", fieldId: "F11" \}\)/);
  assert.match(m, /f15: updateProjectV2ItemFieldValue\(input: \{ [^}]*value: \{ date: "2026-10-07" \} \}\)/);
  assert.equal((m.match(/: (update|clear)ProjectV2ItemFieldValue/g) ?? []).length, Object.keys(FIELDS).length);
  const renamed = { ...fieldIds };
  delete renamed['Passed (%)'];
  const values = carFields({ car: CAR, events: EVENTS, reviews: REVIEWS, tests: TESTS });
  const partial = mutationFor({ projectId: 'P', itemId: 'I', fieldIds: renamed, values });
  assert.equal((partial.match(/: (update|clear)ProjectV2ItemFieldValue/g) ?? []).length, Object.keys(FIELDS).length - 1);
  assert.deepEqual(missingFields({ fieldIds: renamed, values }), ['Passed (%)']);
  assert.deepEqual(missingFields({ fieldIds, values }), []);
  const noTrain = { ...fieldIds };
  delete noTrain.Train;
  assert.doesNotMatch(mutationFor({ projectId: 'P', itemId: 'I', fieldIds: noTrain, values: { Train: null } }), /Train|F16/);
});

test('the board item is found, or the issue is added to the board', () => {
  const answer = (items) => JSON.stringify({ data: { repository: { issue: { url: 'https://github.com/o/r/issues/488', projectItems: { nodes: items } } } } });
  const calls = [];
  const gh = (items) => (args) => (calls.push(args[0] + ' ' + args[1]), args[0] === 'api' ? answer(items) : 'PVTI_added');
  assert.equal(itemOf(488, { gh: gh([{ id: 'PVTI_other', project: { number: 9 } }, { id: 'PVTI_ours', project: { number: BOARD.number } }]) }), 'PVTI_ours');
  calls.length = 0;
  assert.equal(itemOf(488, { gh: gh([{ id: 'PVTI_other', project: { number: 9 } }]) }), 'PVTI_added');
  assert.deepEqual(calls, ['api graphql', 'project item-add']);
});

test('the failure path warns and never throws', async () => {
  const errs = [];
  const write = process.stderr.write;
  process.stderr.write = (s) => (errs.push(String(s)), true);
  try {
    const down = await projectFields(549, { post: true, readCarImpl: async () => { throw new Error('query: 503'); } });
    assert.deepEqual([down.ok, down.error], [false, 'query: 503']);
    const noIssue = await projectFields(554, { post: true, readCarImpl: async () => ({ car: { ...CAR, car_issue: null } }), gh: () => assert.fail('no write without an issue') });
    assert.equal(noIssue.ok, false);
  } finally {
    process.stderr.write = write;
  }
  assert.match(errs.join(''), /board fields: PR #549 not written \(query: 503\); nothing else is affected/);
});

test('query tries a 5xx once more, never a 4xx', async () => {
  const ok = { ok: true, status: 200, text: async () => JSON.stringify({ jobComplete: true, schema: { fields: [{ name: 'n' }] }, rows: [{ f: [{ v: '1' }] }] }) };
  const statuses = [];
  const flaky = [{ ok: false, status: 503, text: async () => 'backend' }, ok];
  const rows = await query('SELECT 1', { token: 't', retryMs: 0, fetchImpl: async () => { const r = flaky.shift(); statuses.push(r.status); return r; } });
  assert.deepEqual([statuses, rows], [[503, 200], [{ n: '1' }]]);
  let calls = 0;
  await assert.rejects(query('SELECT x', { token: 't', retryMs: 0, fetchImpl: async () => (calls++, { ok: false, status: 400, text: async () => 'bad' }) }), /query: 400/);
  assert.equal(calls, 1);
});

test("a ride that cannot be read fails the car's read", async () => {
  const { readCar } = await import('../../quality/car-summary.mjs');
  const queryImpl = async (sql) => {
    if (sql.includes('cars_latest')) return [{ pr: '549', car_issue: '488', branch: 'feat/488-x', version: '0.1.207' }];
    if (sql.includes('car_events_latest') && sql.includes("stage != 'issue_opened'")) throw new Error('query: 403 quota');
    return [];
  };
  await assert.rejects(readCar(549, { token: 't', queryImpl }), /query: 403 quota/);
});

test("a train's label: date, short name, version, flags, closing dot", async () => {
  const { trainLabel, shortNameOf, trainVersionOf, flagsOf, labelOf } = await import('../../quality/project-fields.mjs');
  assert.equal(trainLabel({ started: '2026-10-07', shortName: 'Valuables Post-Launch', version: '0.5.3', flags: 2 }), '🚅 · 2026-10-07 · Valuables Post-Launch · v0.5.3 · 🚩🚩 ·');
  assert.equal(trainLabel({ started: '2026-10-07', shortName: 'Valuables Intro' }), '🚅 · 2026-10-07 · Valuables Intro ·');
  assert.equal(shortNameOf({ body: 'x\n**Short name:** Valuables Intro\n', title: 'ignored' }), 'Valuables Intro');
  assert.equal(shortNameOf({ body: '**Short name:** New Release Process. This is the group label on Train Guard (#605).', title: '' }), 'New Release Process', 'the value ends with its sentence (#616)');
  assert.equal(shortNameOf({ body: 'Short name: Valuables Intro (the first one)', title: '' }), 'Valuables Intro');
  assert.equal(shortNameOf({ body: 'Short name: <one or two words>', title: 'Autopilot session 2026-10-08: New Release Process (#611, #600)' }), 'New Release Process', 'the template placeholder is not a name');
  assert.equal(shortNameOf({ body: '', title: 'Autopilot session: drawer, property valuations, Valuables known issues' }), 'drawer, property va…');
  assert.equal(shortNameOf({ body: 'Short name: A very long short name indeed', title: '' }).length, 20);
  assert.equal(trainVersionOf({ body: 'Version: 0.5.1', versions: ['0.1.9'] }), '0.5.1');
  assert.equal(trainVersionOf({ body: '**Version:** 0.5.2. The train release.', versions: [] }), '0.5.2');
  assert.equal(trainVersionOf({ body: '', versions: ['0.1.233', '0.1.224', '0.1.230', '0.1.224'] }), '0.1.224–0.1.233');
  assert.equal(trainVersionOf({ body: '', versions: ['0.1.99', '0.1.100'] }), '0.1.99–0.1.100', 'numeric, not string order');
  assert.equal(trainVersionOf({ body: '', versions: ['0.1.7'] }), '0.1.7');
  assert.equal(trainVersionOf({ body: 'Version: 0.5.<x>', versions: [] }), null);
  const registry = "  { key: 'a', owner: '#606' },\n  { key: 'b', owner: \"#700\" },\n  { key: 'c', owner: '#606' },";
  assert.equal(flagsOf([616, 606, 605], registry), 2);
  assert.equal(flagsOf([616], registry), 0);
  const issue = { title: 'Autopilot session 2026-10-08: New Release Process (#611)', body: '', cars: [606] };
  assert.deepEqual(labelOf({ train: 616, issue, started: '2026-10-08', versions: ['0.1.239', '0.1.247'], registry }), { label: '🚅 · 2026-10-08 · New Release Process · v0.1.239–0.1.247 · 🚩🚩 ·', relabel: true });
  assert.equal(labelOf({ train: 616, issue, started: '2026-10-08', versions: null, registry }).relabel, false);
  assert.equal(labelOf({ train: 616, issue, started: '2026-10-08', versions: ['0.1.239'], registry: null }).relabel, false, 'an unread registry is a failed read too');
});

test("a train's option: found by its description, relabelled in place, or made", async () => {
  const { ensureTrainOption, mutationFor: m } = await import('../../quality/project-fields.mjs');
  let options;
  const sent = [];
  const gh = (args) => {
    const q = args.find((a) => a.startsWith('query='));
    if (q.startsWith('query=query { node(')) return JSON.stringify({ data: { node: { options } } });
    sent.push(q);
    if (q.includes('updateProjectV2Field')) {
      const list = [...q.matchAll(/\{ (?:id: "([^"]+)", )?name: "([^"]+)", color: \w+, description: "([^"]*)" \}/g)].map(([, id, name, description]) => ({ id: id ?? 'oNew', name, description }));
      return JSON.stringify({ data: { updateProjectV2Field: { projectV2Field: { options: list } } } });
    }
    return JSON.stringify({ data: { createProjectV2Field: { projectV2Field: { options: [{ id: 'oMade', name: 'x', description: 'train #485' }] } } } });
  };
  const fields = [{ id: 'FT', name: 'Train' }];
  const L616 = '🚅 · 2026-10-08 · New Release Process · 🚩 ·';
  options = [{ id: 'o616', name: L616, description: 'train #616', color: 'GRAY' }, { id: 'o588', name: '🚅 · 2026-10-07 · Phase 4 ·', description: 'train #588', color: 'BLUE' }];
  assert.equal(ensureTrainOption({ projectId: 'P', fields, train: 616, label: L616, gh }), 'o616');
  assert.equal(sent.length, 0);
  assert.equal(ensureTrainOption({ projectId: 'P', fields, train: 616, label: '🚅 · 2026-10-08 · New Release Process · v0.5.0 · 🚩 ·', gh }), 'o616');
  assert.equal(sent.length, 1);
  assert.match(sent[0], /\[\{ id: "o616", name: "🚅 · 2026-10-08 · New Release Process · v0\.5\.0 · 🚩 ·", color: GRAY, description: "train #616" \}, \{ id: "o588", name: "🚅 · 2026-10-07 · Phase 4 ·", color: BLUE, description: "train #588" \}\]/);
  sent.length = 0;
  assert.equal(ensureTrainOption({ projectId: 'P', fields, train: 616, label: 'something else', relabel: false, gh }), 'o616');
  assert.equal(sent.length, 0);
  options = [{ id: 'o616', name: '🚄 2026-10-08 · #616 · New Release Process (#611, #6…', description: '', color: 'GRAY' }, { id: 'o343', name: '🚄 2026-10-05 · #343 · y', description: '', color: 'GRAY' }];
  sent.length = 0;
  assert.equal(ensureTrainOption({ projectId: 'P', fields, train: 616, label: L616, gh }), 'o616');
  assert.equal(sent.length, 1);
  assert.match(sent[0], /\{ id: "o616", name: "🚅 · 2026-10-08 · New Release Process · 🚩 ·", color: GRAY, description: "train #616" \}, \{ id: "o343", name: "🚄 2026-10-05 · #343 · y", color: GRAY, description: "train #343" \}/);
  sent.length = 0;
  ensureTrainOption({ projectId: 'P', fields, train: 343, label: 'ignored', relabel: false, gh });
  assert.match(sent[0], /\{ id: "o343", name: "🚄 2026-10-05 · #343 · y", color: GRAY, description: "train #343" \}/);
  // Every mutation selects the union's fields through a fragment: a bare field on a union is refused by GitHub.
  for (const q of sent) assert.doesNotMatch(q, /projectV2Field \{ (?!\.\.\. on )/);
  options = [{ id: 'o616', name: L616, description: 'train #616' }, { id: 'o343', name: '🚄 2026-10-05 · #343 · y', description: 'train #343' }];
  sent.length = 0;
  assert.equal(ensureTrainOption({ projectId: 'P', fields, train: 520, label: '🚅 · 2026-10-06 · Pre-launch ·', gh }), 'oNew');
  assert.match(sent[0], /\{ id: "o616"[^}]*\}, \{ name: "🚅 · 2026-10-06 · Pre-launch ·", color: GRAY, description: "train #520" \}, \{ id: "o343"/);
  // A read that is not sure of the options never writes: an empty list sent back would delete every train's option.
  sent.length = 0;
  for (const answer of [{ data: { node: null } }, { errors: [{ message: 'rate limited' }], data: { node: { options: [] } } }]) {
    const ghBad = (args) => (args.find((a) => a.startsWith('query=')).startsWith('query=query { node(') ? JSON.stringify(answer) : gh(args));
    assert.throws(() => ensureTrainOption({ projectId: 'P', fields, train: 777, label: '🚅 · 2026-10-09 · new ·', gh: ghBad }), /could not be read/);
  }
  options = [{ id: 'o616', name: L616, description: 'train #616' }];
  assert.throws(() => ensureTrainOption({ projectId: 'P', fields: [{ id: 'FT', name: 'Train', options: [{ id: 'o616' }, { id: 'o343' }] }], train: 777, label: '🚅 · 2026-10-09 · new ·', gh }), /miss 1 the field list shows/);
  assert.equal(sent.length, 0, 'nothing written');
  options = [{ id: 'o701', name: '🚅 · 2026-10-08 · B ·', description: 'train #701' }, { id: 'o700', name: '🚅 · 2026-10-07 · A ·', description: 'train #700' }];
  sent.length = 0;
  assert.equal(ensureTrainOption({ projectId: 'P', fields, train: 700, label: '🚅 · 2026-10-09 · A ·', gh }), 'o700');
  assert.match(sent[0], /\[\{ id: "o700", name: "🚅 · 2026-10-09 · A ·"[^}]*\}, \{ id: "o701"/);
  options = [{ id: 'o616', name: '🚅 · 2026-10-08 · New Release Process · 🚩 ·', description: 'train #616' }];
  sent.length = 0;
  assert.equal(ensureTrainOption({ projectId: 'P', fields, train: 616, label: '🚅 · 2026-10-08 · New Release Process ·', gh }), 'o616');
  assert.equal(sent.length, 0, 'the 🚩 kept: nothing to write');
  sent.length = 0;
  assert.equal(ensureTrainOption({ projectId: 'P', fields: [], train: 485, label: '🚅 · 2026-10-07 · z ·', gh }), 'oMade');
  assert.match(sent[0], /createProjectV2Field\(input: \{ projectId: "P", dataType: SINGLE_SELECT, name: "Train", singleSelectOptions: \[\{ name: "🚅 · 2026-10-07 · z ·", color: GRAY, description: "train #485" \}/);
  const ids = Object.fromEntries(Object.keys(FIELDS).map((n, i) => [n, `F${i}`]));
  assert.match(m({ projectId: 'P', itemId: 'I', fieldIds: ids, values: { Train: 'o485' } }), /value: \{ singleSelectOptionId: "o485" \}/);
});

test('a new option is placed by its train start, newest first', async () => {
  const { placeOption } = await import('../../quality/project-fields.mjs');
  const opts = [{ id: 'a', name: '2026-10-07 · #485 · x' }, { id: 'b', name: '2026-10-05 · #343 · y' }];
  assert.equal(placeOption([{ id: 'a', name: '🚄 2026-10-07 · #485 · x' }, { id: 'b', name: '2026-10-05 · #343 · y' }], '🚄 2026-10-06 · #520 · z')[1].name, '🚄 2026-10-06 · #520 · z');
  assert.deepEqual(placeOption(opts, '2026-10-06 · #520 · z').map((o) => o.name.slice(0, 16)), ['2026-10-07 · #48', '2026-10-06 · #52', '2026-10-05 · #34']);
  assert.equal(placeOption(opts, '2026-10-09 · #600 · new')[0].name, '2026-10-09 · #600 · new');
  assert.equal(placeOption(opts, '2026-10-01 · #300 · old').at(-1).name, '2026-10-01 · #300 · old');
  assert.equal(placeOption(opts, '2026-10-06 · #520 · z')[1].id, undefined);
  const same = [{ id: 'a', name: '🚅 · 2026-10-07 · B ·', description: 'train #600' }, { id: 'b', name: '🚅 · 2026-10-07 · A ·', description: 'train #500' }];
  assert.equal(placeOption(same, { name: '🚅 · 2026-10-07 · C ·', description: 'train #550' })[1].description, 'train #550');
});

// #315: Train Guard's groups follow the options' order, and the label's date (forming or start) mixed the trains.
test('the options sort by version, newest first, whatever their dates and issue numbers', async () => {
  const { placeOption } = await import('../../quality/project-fields.mjs');
  const rt = [
    { id: 'o309', name: '🚅 · 2026-11-03 · TS Foundations · v0.7.14 ·', description: 'train #309' },
    { id: 'o231', name: '🚅 · 2026-11-03 · macOS & Wizard · v0.7.12 ·', description: 'train #231' },
    { id: 'o229', name: '🚅 · 2026-11-03 · SQLite Store · v0.7.10 ·', description: 'train #229' },
    { id: 'o187', name: '🚅 · 2026-11-03 · Terminal Update · v0.7.9 ·', description: 'train #187' },
    { id: 'o232', name: '🚅 · 2026-11-02 · Wizard & Telemetry · v0.7.13 ·', description: 'train #232' },
  ];
  const out = placeOption(rt, { name: '🚅 · 2026-11-03 · Local Journal · v0.7.11 · 🫵⛏️ ·', description: 'train #230' });
  assert.deepEqual(out.map((o) => o.name.match(/v[\d.]+/)[0]), ['v0.7.14', 'v0.7.13', 'v0.7.12', 'v0.7.11', 'v0.7.10', 'v0.7.9']);
  // Every option goes back with its id and description: the write recreates, and empties, any it sends without its id.
  for (const o of rt) assert.deepEqual(out.find((x) => x.id === o.id), o);
});

test("the first product's labels: a cart above its train, a range by its upper end, an old label with no version below them by date", async () => {
  const { placeOption, versionOf } = await import('../../quality/train-options.mjs');
  assert.deepEqual(versionOf({ name: '🚅 · 2026-10-08 · New Release Process · v0.1.239–0.5.0.0 · 🚩 ·' }), [0, 5, 0, 0]);
  assert.equal(versionOf({ name: '🚄 2026-10-07 · #588 · Phase 4 close-out' }), null);
  // A "vN.N" inside the short name is not the version (#317's review, S1).
  assert.deepEqual(versionOf({ name: '🚅 · 2026-10-07 · Parser v2.0 · v0.5.3 ·' }), [0, 5, 3]);
  assert.equal(versionOf({ name: '🚅 · 2026-11-03 · Release v2.0 ·' }), null);
  const first = [
    { id: 'old', name: '🚄 2026-10-07 · #588 · Phase 4 close-out' },
    { id: 'range', name: '🚅 · 2026-10-08 · New Release Process · v0.1.239–0.5.0.0 · 🚩 ·' },
    { id: 'train', name: '🚅 · 2026-10-20 · Train · v0.5.17 ·' },
    { id: 'older', name: '🚄 2026-10-05 · #343 · Valuables' },
    { id: 'none', name: 'a name by hand' },
  ];
  const out = placeOption(first, { id: 'cart', name: '🛒 · 2026-10-21 · Cart · v0.5.17.1 ·' });
  assert.deepEqual(out.map((o) => o.id), ['cart', 'train', 'range', 'old', 'older', 'none']);
});

test('To Pay (USD): the OpenAI key only, and the close-out is money, not a round', () => {
  const reviews = [
    { round: '1', reviewer: 'sonnet', billing: 'subscription', verified_real: '2', verified_false: '0', cost_usd: '1.2' },
    { round: '1', reviewer: 'gemini', billing: 'credits', verified_real: '1', verified_false: '1', cost_usd: '0.8' },
    { round: null, reviewer: 'codex', billing: 'platform key', source: 'codex-train', verified_real: null, verified_false: null, cost_usd: '0.41' },
  ];
  const f = carFields({ car: CAR, events: EVENTS, reviews, tests: [] });
  assert.deepEqual([f['To Pay (USD)'], f.Rounds, f['Findings real'], f['Findings false'], f['Cost (USD)']], [0.41, 1, 3, 1, 2.41]);
  assert.equal(carFields({ car: CAR, events: EVENTS, reviews: reviews.slice(0, 2), tests: [] })['To Pay (USD)'], 0);
  assert.equal(carFields({ car: CAR, events: EVENTS, reviews: [{ ...reviews[2], cost_usd: null }], tests: [] })['To Pay (USD)'], null);
});

test("the car's rounds leave the close-out out", async () => {
  const { readCar } = await import('../../quality/car-summary.mjs');
  const queryImpl = async (sql) => {
    if (sql.includes('cars_latest')) return [{ pr: '549', car_issue: '488', branch: 'feat/488-x', version: '0.1.207' }];
    if (sql.includes('review_runs_latest')) return [
      { round: null, head: 'm'.repeat(40), reviewer: 'codex', source: 'codex-train' },
      { round: '1', head: 'a'.repeat(40), reviewer: 'sonnet', source: 'car-report' },
      { round: '2', head: 'b'.repeat(40), reviewer: 'sonnet', source: 'car-report' },
    ];
    return [];
  };
  const car = await readCar(549, { token: 't', queryImpl });
  assert.deepEqual(car.rounds.map((r) => r.head[0]), ['a', 'b']);
});

test('only what changed is written', () => {
  const node = { fieldValues: { nodes: [
    { text: '0.1.207', field: { name: 'Version' } },
    { number: 41, field: { name: 'PR to live (min)' } },
    { date: '2026-10-07', field: { name: 'Live' } },
    { optionId: 'opt-485', field: { name: 'Train' } },
    {},
  ] } };
  const current = valuesOf(node);
  assert.deepEqual(current, { Version: '0.1.207', 'PR to live (min)': 41, Live: '2026-10-07', Train: 'opt-485' });
  assert.equal(same('number', 41, '41'), true);
  assert.equal(same('number', 41, 42), false);
  assert.equal(same('text', null, null), true);
  assert.equal(same('number', 3, null), false);
  assert.equal(same('date', null, '2026-10-07'), false);
  const fieldIds = Object.fromEntries(Object.keys(FIELDS).map((name, i) => [name, `F${i}`]));
  const values = { Version: '0.1.207', 'PR to live (min)': 41, Rounds: 2, Live: '2026-10-07', Train: 'opt-485' };
  const m = mutationFor({ projectId: 'P', itemId: 'I', fieldIds, values, current });
  assert.equal((m.match(/ProjectV2ItemFieldValue/g) ?? []).length, 1);
  assert.match(m, /fieldId: "F2", value: \{ number: 2 \}/);
  assert.doesNotMatch(mutationFor({ projectId: 'P', itemId: 'I', fieldIds, values: current, current }), /ProjectV2ItemFieldValue/);
  assert.match(mutationFor({ projectId: 'P', itemId: 'I', fieldIds, values: { ...current, 'PR to live (min)': null }, current }), /clearProjectV2ItemFieldValue\(input: \{ [^}]*fieldId: "F1"/);
  const gh = () => JSON.stringify({ data: { repository: { issue: { url: 'u', projectItems: { nodes: [{ id: 'PVTI_ours', project: { number: BOARD.number }, ...node }] } } } } });
  assert.deepEqual(itemState(488, { gh }), { id: 'PVTI_ours', values: current });
});

test('board fields are found by id, so a rename keeps them filling', async () => {
  const { boardFields, valuesOf, fieldOf } = await import('../../quality/project-fields.mjs');
  const fields = [
    { id: FIELD_IDS['PR to live (min)'], name: 'Go Live 🕘' },
    { id: FIELD_IDS['To Pay (USD)'], name: 'Actual💲' },
    { id: FIELD_IDS['Findings real'], name: 'Real 🪲' },
    { id: FIELD_IDS['Car #'], name: 'Car no.' },
    { id: 'PVTF_new', name: 'Something new' },
  ];
  const gh = (args) => (args[1] === 'view' ? 'P' : JSON.stringify({ fields }));
  const { fieldIds } = boardFields({ gh });
  assert.equal(fieldIds['PR to live (min)'], FIELD_IDS['PR to live (min)']);
  assert.equal(fieldIds['To Pay (USD)'], FIELD_IDS['To Pay (USD)']);
  assert.equal(fieldIds['Car #'], FIELD_IDS['Car #']);
  assert.equal(fieldIds['Something new'], 'PVTF_new');
  assert.equal(fieldOf([{ id: 'X', name: 'Version' }], 'Version').id, 'X');
  assert.equal(fieldOf(fields, 'Version'), undefined);
  const node = { fieldValues: { nodes: [{ number: 41, field: { id: FIELD_IDS['PR to live (min)'], name: 'Go Live 🕘' } }, { number: 0.53, field: { id: FIELD_IDS['To Pay (USD)'], name: 'Actual💲' } }, { text: 'x', field: { id: 'PVTF_other', name: 'Notes' } }] } };
  assert.deepEqual(valuesOf(node), { 'PR to live (min)': 41, 'To Pay (USD)': 0.53, Notes: 'x' });
});

test('a car of two PRs: every round, run, finding and cost, with the newest version and day', () => {
  const second = {
    car: { pr: 550, car_issue: 488, version: '0.1.208', opened_at: '2026-10-08T10:00:00.000Z' },
    events: [{ stage: 'pr_opened', ts: '2026-10-08T10:00:00.000Z' }, { stage: 'live', ts: '2026-10-08T10:07:00.000Z', detail: 'acme-app' }],
    reviews: [{ round: '1', reviewer: 'sonnet', verified_real: '0', verified_false: '0', cost_usd: '0.1' }],
    tests: [{ verdict: 'PASSED', cost_usd: '0.2' }],
  };
  const first = { car: CAR, events: EVENTS, reviews: REVIEWS, tests: TESTS };
  const both = combineCars([second, first]);
  assert.deepEqual(both, {
    Version: '0.1.208',
    'PR to live (min)': 48,
    Rounds: 3,
    'Test runs': 4,
    'Passed (%)': 75,
    'Tests passed (%)': null,
    'Flaky runs': 0,
    'Dev Time (min)': null,
    'Release Time (min)': null,
    'Findings real': 4,
    'Findings false': 2,
    'Cost (USD)': 3.04,
    'To Pay (USD)': 0,
    Live: '2026-10-08',
  });
  assert.deepEqual(combineCars([first, second]), both, 'whichever PR writes it');
  assert.equal(combineCars([second, { ...first, reviews: [{ ...REVIEWS[0], cost_usd: null }] }])['Cost (USD)'], null, 'an unknown part is an unknown total');
  assert.deepEqual(combineCars([first]), carFields(first));
  const bare = { car: { pr: 551, car_issue: 488, version: '0.1.209', opened_at: '2026-10-09T10:00:00.000Z', merged_at: '2026-10-09T10:05:00.000Z' }, events: [{ stage: 'pr_opened', ts: '2026-10-09T10:00:00.000Z' }, { stage: 'live', ts: '2026-10-09T10:06:00.000Z', detail: 'acme-app' }], reviews: [], tests: [] };
  const three = combineCars([first, second, bare]);
  assert.deepEqual([three.Rounds, three['Findings real'], three['Cost (USD)'], three['Test runs'], three.Version], [3, 4, 3.04, 4, '0.1.209']);
  const closed = { ...bare, car: { ...bare.car, merged_at: null, opened_at: '2026-10-01T00:00:00.000Z' }, events: [{ stage: 'pr_opened', ts: '2026-10-01T00:00:00.000Z' }] };
  assert.equal(combineCars([{ ...first, car: { ...CAR, merged_at: '2026-10-07T09:30:00.000Z' } }, closed])['PR to live (min)'], 41);
  assert.equal(combineCars([{ ...second, car: { ...second.car, opened_at: null } }, first]).Version, '0.1.207');
});

test('a car of two PRs: one summary with a section per PR, oldest first', async () => {
  const { carSummary } = await import('../../quality/car-summary.mjs');
  const { SUMMARY_MARK } = await import('../../quality/summary.mjs');
  const rows = {
    618: { pr: 618, car_issue: 587, train_issue: 588, version: '0.1.235', branch: 'feat/587-terms-launch', state: 'MERGED', opened_at: '2026-10-08T13:00:00Z', merged_at: '2026-10-08T14:05:00Z' },
    619: { pr: 619, car_issue: 587, train_issue: 588, version: '0.1.236', branch: 'feat/587-terms-launch-flag', state: 'MERGED', opened_at: '2026-10-08T14:30:00Z', merged_at: '2026-10-08T14:47:00Z' },
  };
  const queryImpl = async (sql) => {
    const one = sql.match(/cars_latest` WHERE pr = (\d+)/);
    if (one) return [rows[one[1]]];
    const others = sql.match(/cars_latest` WHERE car_issue = 587 AND pr != (\d+)/);
    if (others) return Object.keys(rows).filter((pr) => pr !== others[1]).map((pr) => ({ pr }));
    return [];
  };
  const { ok, body, issue } = await carSummary(619, { token: 't', queryImpl, now: '2026-10-08T16:00:00Z' });
  assert.equal(ok, true);
  assert.equal(issue, 587);
  assert.equal(body.split(SUMMARY_MARK).length - 1, 1, 'one mark for the one comment');
  const first = body.indexOf('PR #618');
  const second = body.indexOf('PR #619');
  assert.ok(first > -1 && second > first, 'both PRs, the older first');
});

test('a re-run of a timed-out commit reads as one flaky run, not half a car failed', () => {
  const runs = [
    { commit: 'aaa', started_at: '2026-10-08T10:00:00Z', verdict: 'FAILED', tests_total: '4700', tests_passed: '4687', tests_skipped: '5', cost_usd: '0.2' },
    { commit: 'aaa', started_at: '2026-10-08T10:10:00Z', verdict: 'PASSED', tests_total: '4700', tests_passed: '4695', tests_skipped: '5', cost_usd: '0.2' },
  ];
  const f = carFields({ car: CAR, events: EVENTS, reviews: REVIEWS, tests: runs });
  assert.deepEqual([f['Passed (%)'], f['Tests passed (%)'], f['Flaky runs']], [50, 99.9, 1]);
  assert.equal(flakyRuns([{ ...runs[0], commit: 'aaa' }, { ...runs[1], commit: 'bbb' }]), 0);
  assert.equal(flakyRuns([{ ...runs[1], started_at: '2026-10-08T09:00:00Z' }, runs[0]]), 0);
  assert.equal(flakyRuns([{ ...runs[0], wall_seconds: '1800' }, { ...runs[1], started_at: '2026-10-08T10:05:00Z', wall_seconds: '300' }]), 0);
  assert.equal(flakyRuns([{ ...runs[0], wall_seconds: '300' }, { ...runs[1], started_at: '2026-10-08T10:05:00Z', wall_seconds: '600' }]), 1);
  assert.equal(testsPassedPct([runs[1], { verdict: 'FAILED', tests_total: null, tests_passed: null }]), 100);
  assert.equal(testsPassedPct([]), null);
  const two = combineCars([{ car: CAR, events: EVENTS, reviews: REVIEWS, tests: [runs[0]] }, { car: { ...CAR, pr: 551, opened_at: '2026-10-09T10:00:00.000Z' }, events: [], reviews: [], tests: [runs[1]] }]);
  assert.deepEqual([two['Tests passed (%)'], two['Flaky runs']], [99.9, 1]);
});

test('a car with nothing shipped or nothing run reads unknown, not 0', () => {
  const bare = (pr) => ({ car: { pr, car_issue: 1, opened_at: `2026-10-0${pr}T00:00:00.000Z` }, events: [], reviews: [], tests: [] });
  const both = combineCars([bare(1), bare(2)]);
  assert.deepEqual([both['PR to live (min)'], both['Cost (USD)']], [null, null]);
});

test('a label keeps the flags its option shows', async () => {
  const { withFlagsOf } = await import('../../quality/project-fields.mjs');
  assert.equal(withFlagsOf('🚅 · d · N ·', '🚅 · d · N · 🚩🚩 ·'), '🚅 · d · N · 🚩🚩 ·');
  assert.equal(withFlagsOf('🚅 · d · N · v0.5.1 · 🚩 ·', 'old · 🚩🚩 ·'), '🚅 · d · N · v0.5.1 · 🚩🚩 ·');
  assert.equal(withFlagsOf('🚅 · d · N · 🚩🚩🚩 ·', '🚅 · d · N · 🚩 ·'), '🚅 · d · N · 🚩🚩🚩 ·');
  assert.equal(withFlagsOf('🚅 · d · N ·', '🚄 2026-10-07 · #588 · x'), '🚅 · d · N ·');
});
