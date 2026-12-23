// Imported first: made-up names and an isolated HOME, before the code under test.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { build, rolesOf, rolesRow } from '../../train/snapshot.mjs';
import { carFacts } from '../../train/status/car-facts.mjs';
import { carTable } from '../../train/ops/core/cars.mjs';
import { trainDetail } from '../../train/ops/core/model.mjs';
import { rolesLine } from '../../train/watch/train-cost.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';

const AT = '2026-12-21T12:00:00.000Z';
const MODEL = 'gpt-6.3-astra';
const HELPERS = 'claude-opus-5-5';
const ROLES = { conductorModel: 'claude-sonnet-5-5', conductorEffort: 'high', subagentModel: HELPERS, developerEffort: 'high', developerExecutor: 'codex', developerModel: MODEL };
const DETAIL = `conductor claude-sonnet-5-5 high developers ${MODEL} high executor codex helpers ${HELPERS}`;
const ASKED = { at: AT, conductor: { model: ROLES.conductorModel, effort: 'high' }, developers: { model: MODEL, effort: 'high' }, executor: 'codex', helpers: HELPERS };
const planned = (car, effort = null) => ({ car, state: 'planned', title: `Car ${car}`, depends: [], effort_set: effort });
const trainOf = (cars = [], roles = ASKED) => ({ train: 39, state: 'running', kind: 'standard', version: '0.8.7.1', roles, cars });
const rawOf = (t, quality = {}) => ({ calls: { status: { ok: true, data: { status: { trains: [t] } } }, train_quality: { 39: quality } } });

// Render the page's actual functions, as ops-card-number-2272.test.mjs does.
// Only unrelated sections are stubbed; roles and effort markup run unchanged.
function pageFunctions() {
  const page = fs.readFileSync(new URL('../../train/ops/index.html', import.meta.url), 'utf8');
  const esc = page.match(/^const esc = .*/m)?.[0];
  assert.ok(esc, 'the page declares its escaping helper');
  const start = page.indexOf('const sizeCell = ');
  const end = page.indexOf('\nconst goSaid = ', start);
  assert.ok(start >= 0 && end > start, 'the page contains its car cells and detail renderer');
  return new Function('stagesHtml', `${esc}\n${page.slice(start, end)}\nreturn { carCell, detailHtml: (d) => {
    carTableHtml = () => ''; reviewTableHtml = () => ''; return detailHtml(d);
  } };`)(() => '');
}
const textOf = (html) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const rolesHtml = (roles) => pageFunctions().detailHtml({ roles, state: 'running', critical_path: [] });

test('[2600-364e5f] the dispatcher records Codex developers separately from Claude helpers and reads the ten words back', () => {
  const row = rolesRow(39, ROLES, AT);
  assert.equal(row.detail, DETAIL);
  assert.deepEqual(rolesOf([row]), ASKED);
});

test('[2600-364e5f] a recorded ten-word roles row reaches the Factory Center and tw with its executor and helpers', () => {
  const read = rolesOf([{ ts: AT, detail: DETAIL }]);
  assert.deepEqual(read, ASKED);
  const t = trainOf([], read);
  assert.deepEqual(trainDetail(rawOf(t), 39).roles, { conductor: ASKED.conductor, developers: ASKED.developers, executor: 'codex', helpers: HELPERS });
  const html = textOf(rolesHtml(ASKED));
  assert.ok(html.includes(`developers codex ${MODEL} (high)`), html);
  assert.ok(html.includes(`helpers ${HELPERS}`), html);
  const line = rolesLine({ conductor: { models: '', effort: null }, car: { models: '', effort: null } }, ASKED);
  assert.match(line, /\bcodex\b/i);
});

test('[2600-364e5f] the roles panel renders the developer executor beside its model and names the Claude helpers', () => {
  const html = textOf(rolesHtml(ASKED));
  assert.ok(html.includes(`developers codex ${MODEL} (high)`), html);
  assert.ok(html.includes(`helpers ${HELPERS}`), html);
});

test('[2600-3d5d55] the roles panel explicitly labels a historical unknown executor', () => {
  assert.match(textOf(rolesHtml({ ...ASKED, executor: null, helpers: null })), /executor not recorded/);
});

test('[2600-2af73d] the driver default stays CODEX_MODEL in the journal and is named as the default in the roles panel', () => {
  const row = rolesRow(39, { ...ROLES, developerModel: 'CODEX_MODEL' }, AT);
  assert.equal(row.detail, DETAIL.replace(MODEL, 'CODEX_MODEL'));
  assert.equal(rolesOf([row])?.developers.model, 'CODEX_MODEL');
  const html = rolesHtml({ ...ASKED, developers: { model: 'CODEX_MODEL', effort: 'high' } });
  assert.match(html, /codex/i);
  assert.match(html, /CODEX_MODEL/);
  assert.match(html, /default/i);
});

test('[2600-2af73d] Claude-only roles use the helpers model for developers and explicitly record the Claude executor', () => {
  // trainRoles leaves developerExecutor absent for a Claude-only train.
  const { developerExecutor, developerModel, ...claude } = ROLES;
  const row = rolesRow(39, claude, AT);
  assert.equal(row.detail, `conductor claude-sonnet-5-5 high developers ${HELPERS} high executor claude helpers ${HELPERS}`);
  const read = rolesOf([row]);
  assert.equal(read?.developers.model, HELPERS);
  assert.equal(read?.executor, 'claude');
  assert.equal(read?.helpers, HELPERS);
});

test('[2600-3d5d55] a six-word historical row has unknown executor and helpers, displayed without guessing', () => {
  const old = rolesOf([{ ts: AT, detail: `conductor claude-sonnet-5-5 high developers ${HELPERS} high` }]);
  assert.equal(old?.developers.model, HELPERS);
  assert.equal(old?.executor, null);
  assert.equal(old?.helpers, null);
  assert.match(textOf(rolesHtml(old)), /executor not recorded/);
});

test('[2600-692ad1] train 39 planned cars read their own effective efforts and display the Codex model', () => {
  const roster = Array.from({ length: 10 }, (_, i) => 29 + i);
  const effort = (car) => car === 29 ? 'medium' : car === 32 ? 'xhigh' : 'high';
  const trains = [{ train_issue: 39, state: 'running', state_at: AT, kind: 'standard', version: '0.8.7.1' }];
  const inputs = [['roster', roster.join(' ')], ...roster.flatMap((car) => [[`car:${car}:size`, '110'], [`effective:${car}:developer_effort`, effort(car)]])]
    .map(([input, value]) => ({ train_issue: 39, input, value, said_at: AT }));
  const rows = { trains, inputs, roles: [{ train_issue: 39, ts: AT, detail: DETAIL }], cars: [], reviews: [], tests: [], costs: [], steps: [], gates: [], handbacks: [], events: [] };
  const snap = build({ trains }, { by: 'heartbeat', at: AT, repo: REPO, deployment: null, rowsAt: AT, journalError: null, dispatcher: null, beats: {}, lanes: {}, versions: null, closeoutReviewers: null, inputsAt: AT, inputsReadAt: AT, status: { rows, error: null }, inbox: { rows: [], at: AT, error: null }, previous: null });
  const t = snap.status.trains[0];
  assert.deepEqual(t.cars.map((c) => [c.car, c.effort_set]), roster.map((car) => [car, effort(car)]));
  const shown = carTable(rawOf(t), t).cars;
  assert.deepEqual(shown.map((c) => [c.n, c.model, c.effort]), roster.map((car) => [car, MODEL, effort(car)]));
  for (const c of shown) {
    const cell = pageFunctions().carCell({}, c, { key: 'effort' });
    assert.match(cell, /class="[^"]*faint/);
    assert.match(cell, /title="[^"]*(configured|set)[^"]*"/i);
  }
});

const pr = (car, number, extra = {}) => ({ repo: REPO, pr: number, car_issue: car, train_issue: 39, branch: `fix/${car}-car`, opened_at: AT, developer_model: null, developer_effort: null, ...extra });
const turn = (car, n, effort, extra = {}) => ({ repo: REPO, car_issue: car, train_issue: 39, execution: `codex:car-${car}`, turn: n, executor: 'codex', model: MODEL, effort, pr: null, outcome: 'done', source: 'fixture', recorded_at: AT, ...extra });

async function factsOn(t, cars = []) {
  const db = fixtureJournal({ rows: { turn_usage: t }, asRows: { cars_latest: cars } });
  try {
    return await carFacts({ train: 39, askAll: async (reads) => ({ journal: null, rows: reads.map(([, sql]) => db.query(sql)) }) });
  } finally {
    db.close();
  }
}

test('[2600-4eade1] car facts keep all three Codex turns, including the first turns with NULL PRs', async () => {
  const turns = [turn(29, 1, 'medium'), turn(30, 1, 'high'), turn(30, 2, 'high', { pr: 45 })];
  const facts = await factsOn(turns, [pr(29, 44), pr(30, 45)]);
  for (const [car, effort] of [[29, 'medium'], [30, 'high']]) {
    const d = facts.cars.find((c) => c.car === car)?.developer;
    assert.equal(d?.effort, effort);
    assert.equal(d?.model, MODEL);
    assert.equal(d?.executor, 'codex');
    assert.equal(d?.effort_from, 'driver');
    assert.ok(Array.isArray(d?.turns), 'turns are per-turn evidence, not a count');
    assert.deepEqual(d.turns.map((t) => [t.execution, Number(t.turn), t.model, t.effort, t.pr == null ? null : Number(t.pr), t.outcome]),
      turns.filter((t) => t.car_issue === car).map((t) => [t.execution, t.turn, t.model, t.effort, t.pr, t.outcome]));
  }
});

test('[2600-4eade1] a car with only a pre-PR turn exists in car facts, scoped to this train and excluding command turns', async () => {
  const facts = await factsOn([turn(29, 1, 'medium'), turn(29, 1, 'low', { train_issue: 38, execution: 'codex:older-train' }), turn(29, 1, 'low', { execution: 'command:fixture', executor: 'command' }), turn(30, 1, 'high', { train_issue: 38 })]);
  assert.deepEqual(facts.cars.map((c) => c.car), [29]);
  const c = facts.cars[0];
  assert.deepEqual(c.prs, []);
  assert.equal(c.developer.effort, 'medium');
  assert.equal(c.developer.effort_from, 'driver');
  assert.equal(c.developer.turns.length, 1);
});

test('[2600-eb46f3] retries at different efforts retain both turns and have no invented single effort', async () => {
  const facts = await factsOn([turn(29, 1, 'medium', { outcome: 'failed' }), turn(29, 1, 'high', { execution: 'codex:retry', pr: 44 })], [pr(29, 44)]);
  const d = facts.cars[0].developer;
  assert.equal(d.effort, null);
  assert.ok(Array.isArray(d.turns), 'mixed levels retain their evidence');
  assert.deepEqual(d.turns.map((t) => t.effort).sort(), ['high', 'medium']);
  const t = trainOf([planned(29)]);
  const row = carTable(rawOf(t, { car_facts: { ok: true, data: facts } }), t).cars[0];
  assert.notEqual(row.effort, 'no effort data');
});

test('[2600-3f926e] a view label never masks the configured effort, and a view observed column is usable', () => {
  const t = trainOf([planned(29)]);
  const quality = (developer, rail) => ({ car_facts: { ok: true, data: { cars: [{ car: 29, developer, reviewers: [] }] } }, railgun: { ok: true, data: { cars: [{ car_issue: 29, ...rail }] } } });
  const set = carTable(rawOf(t, quality({ set_effort: 'medium' }, { developer_effort: null, effort: 'no effort data' })), t).cars[0];
  assert.equal(set.effort, 'medium');
  const observed = carTable(rawOf(t, quality({ set_effort: 'medium' }, { developer_effort: 'high', effort: 'high', effort_from: 'driver' })), t).cars[0];
  assert.equal(observed.effort, 'high');
  const html = textOf(pageFunctions().carCell({}, observed, { key: 'effort' }));
  assert.equal(html, 'high (set medium)');
});

test('[2600-3f926e] transcript evidence wins over driver evidence and a differing configured effort remains visible', async () => {
  const facts = await factsOn([turn(29, 1, 'medium')], [pr(29, 44, { developer_model: HELPERS, developer_effort: 'high', set_developer_effort: 'medium' })]);
  const d = facts.cars[0].developer;
  assert.equal(d.model, HELPERS);
  assert.equal(d.effort, 'high');
  assert.equal(d.effort_from, 'transcript');
  assert.equal(d.set_effort, 'medium');
  const t = trainOf([planned(29)]);
  const row = carTable(rawOf(t, { car_facts: { ok: true, data: facts } }), t).cars[0];
  assert.equal(textOf(pageFunctions().carCell({}, row, { key: 'effort' })), 'high (set medium)');
});

test('[2600-3f926e] the rendered effort cell shows the observed high beside the configured medium', () => {
  const t = trainOf([planned(29)]);
  const facts = { cars: [{ car: 29, reviewers: [], developer: { model: MODEL, effort: 'high', effort_from: 'driver', set_effort: 'medium' } }] };
  const row = carTable(rawOf(t, { car_facts: { ok: true, data: facts } }), t).cars[0];
  assert.equal(textOf(pageFunctions().carCell({}, row, { key: 'effort' })), 'high (set medium)');
});

test('[2600-3f926e] configured-only effort is explicitly set, with unknown reserved for a car with neither evidence nor setting', async () => {
  const facts = await factsOn([], [pr(29, 44, { set_developer_effort: 'medium' })]);
  assert.equal(facts.cars[0].developer.effort_from, 'set');
  const t = trainOf([planned(29), planned(30)]);
  const rows = carTable(rawOf(t, { car_facts: { ok: true, data: facts } }), t).cars;
  assert.equal(rows[0].effort, 'medium');
  assert.equal(rows[1].effort, null);
  const cell = pageFunctions().carCell({}, rows[0], { key: 'effort' });
  assert.match(cell, /class="[^"]*faint/);
  assert.match(cell, /title="[^"]*(configured|set)[^"]*"/i);
});
