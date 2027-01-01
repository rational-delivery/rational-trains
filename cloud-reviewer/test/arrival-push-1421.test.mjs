// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ARRIVAL_KEEP_DAYS, ARRIVAL_RETRY_HOURS, arrivalLine, arrivalManual, arrivalPushes, arrivalStep, arrivedByHand, onTheWay } from '../../train/arrival.mjs';
import { newestArrival } from '../../train/ingest.mjs';
import { FIELDS, notifyCmd, repoEnv, run, stateFile, tick } from '../../train/signal.mjs';
import { writeUi } from '../../train/watch/ui-settings.mjs';
import { restTrains } from '../../ci/test/fixtures/rest-trains.mjs';
import { COMMENTED, accountSaid, carsAsked, carsSaid, commentsSaid, issueGh } from '../../ci/test/fixtures/issue-gh.mjs';

const RETRO = '## Retrospective: train #1351';
const at = (iso) => new Date(iso);

// protects: the line's exact words, the number first: notify.sh links the first issue named
test('#1421 the arrival line', () => {
  assert.equal(arrivalLine({ number: 1351, kind: 'ambulance', shortName: 'Ambulance #4', version: '0.5.26', cars: { done: 15, total: 15 }, manual: false }), '🏁 #1351 🚑💉 Ambulance #4 arrived · v0.5.26.0 live · 15/15 cars');
  assert.equal(arrivalLine({ number: 1351, kind: 'ambulance', shortName: 'Ambulance #4', version: '0.5.26', cars: { done: 15, total: 15 }, manual: true }), '🏁 #1351 🚑💉 Ambulance #4 arrived · v0.5.26.0 live · 15/15 cars · 🫵⛏️');
  assert.equal(arrivalLine({ number: 1167, kind: 'cart', shortName: 'Touch Layout', version: '0.5.21.1', cars: { done: 3, total: 4 } }), '🏁 #1167 🛒 Touch Layout arrived · v0.5.21.1 live · 3/4 cars');
  assert.equal(arrivalLine({ number: 1162, kind: 'standard', shortName: 'Reader Bugs', version: '0.5.21', cars: { done: 12, total: 12 }, manual: null }), '🏁 #1162 🚅 Reader Bugs arrived · v0.5.21.0 live · 12/12 cars', 'unread: no mark');
  assert.equal(arrivalLine({ number: 9, kind: 'nonsense', version: '<0.5.x>', cars: { done: 0, total: 0 } }), '🏁 #9 🚅 arrived', 'no name, no version, no cars: left out');
  assert.equal(arrivalLine({ number: 9, shortName: '**Bold** `x`' }), '🏁 #9 🚅 Bold x arrived');
});

// protects: a push said is never said again; one no channel took is retried with its first line
test('#1421 the once-only rules', () => {
  const now = at('2026-10-22T08:24:00Z');
  const line = '🏁 #1351 🚑💉 Ambulance #4 arrived · v0.5.26.0 live · 15/15 cars';
  const first = arrivalPushes([{ number: 1351, line }], { now });
  assert.deepEqual(first.pushes, [{ number: 1351, line }]);
  const said = first.next(new Set([1351]));
  assert.deepEqual(said, { 1351: { line, at: '2026-10-22T08:24:00.000Z', notifiedAt: '2026-10-22T08:24:00.000Z' } });

  const again = arrivalPushes([{ number: 1351, line: 'another line' }], { saved: said, now: at('2026-10-22T08:44:00Z') });
  assert.deepEqual(again.pushes, [], 'a re-run tick never repeats it');
  assert.match(again.said[0], /^#1351 arrives: its push was said at 2026-10-22T08:24:00.000Z, not again$/);
  assert.deepEqual(again.next(new Set()), said);
  assert.deepEqual(arrivalPushes([], { saved: said, now: at('2026-10-23T08:24:00Z') }).pushes, [], 'nor a later tick with no arrival');

  const lost = first.next(new Set());
  assert.equal(lost[1351].notifiedAt, null);
  const retry = arrivalPushes([], { saved: lost, now: at('2026-10-22T08:44:00Z') });
  assert.deepEqual(retry.pushes, [{ number: 1351, line }]);
  assert.equal(retry.next(new Set([1351]))[1351].notifiedAt, '2026-10-22T08:44:00.000Z');
  assert.deepEqual(retry.next(new Set()), lost, 'still not taken: still kept, its first time kept');
  const late = arrivalPushes([], { saved: lost, now: new Date(now.getTime() + ARRIVAL_RETRY_HOURS * 3_600_000) });
  assert.deepEqual([late.pushes, late.next(new Set())], [[], {}]);
  assert.match(late.said[0], /^#1351's arrival push reached no channel for 24 hours: dropped, never said/);

  assert.deepEqual(arrivalPushes([], { saved: said, now: new Date(now.getTime() + (ARRIVAL_KEEP_DAYS - 1) * 86_400_000) }).next(), said);
  assert.deepEqual(arrivalPushes([], { saved: said, now: new Date(now.getTime() + ARRIVAL_KEEP_DAYS * 86_400_000) }).next(), {});
});

test('#1421 the manual reading: Train Guard’s, past a journal not yet arrived', async () => {
  const token = () => 'tok';
  const asked = [];
  const reading = (r) => async (n, o) => (asked.push([n, o.token]), r);
  assert.equal(await arrivalManual(1351, { manualImpl: reading({ manual: true, open: [{ rule: 'migration' }], done: [], unread: [] }), tokenImpl: token }), true);
  assert.deepEqual(asked, [[1351, 'tok']]);
  assert.equal(await arrivalManual(1351, { manualImpl: reading({ manual: false, open: [], done: [{ rule: 'line' }], unread: [] }), tokenImpl: token }), false);
  assert.equal(await arrivalManual(1351, { manualImpl: reading({ manual: false, withheld: 'running', open: [{ rule: 'migration' }], done: [], unread: [] }), tokenImpl: token }), true, 'withheld for running: the steps decide');
  assert.equal(await arrivalManual(1351, { manualImpl: reading({ manual: false, withheld: 'running', open: [], done: [], unread: ['the migrations'] }), tokenImpl: token }), null);
  assert.equal(await arrivalManual(1351, { manualImpl: reading({ manual: false, withheld: 'running', open: [], done: [], unread: [] }), tokenImpl: token }), false);
  assert.equal(await arrivalManual(1351, { manualImpl: async () => { throw new Error('HTTP 502'); }, tokenImpl: token }), null);
  assert.equal(await arrivalManual(1351, { manualImpl: reading({ manual: null }), tokenImpl: () => { throw new Error('no gcloud'); } }), null);
});

const GO = "## Before the start: the owner's go\n- [x] **Box 1**";
const body = ({ name, version, state, kind = null }) => [...(kind ? [`**Kind:** ${kind}`] : []), `**Short name:** ${name}`, `**Version:** ${version}`, `**State:** ${state}`, '', GO].join('\n');
const values = (fields) => Object.entries(fields).map(([key, value]) => (key === 'Version' ? { text: value, field: { id: FIELDS[key], name: key } } : { name: value, updatedAt: '2026-10-22T07:50:00Z', field: { id: FIELDS[key], name: key } }));
const issue = (number, text, fields, cars) => ({ number, title: `Autopilot train: ${number}`, state: 'OPEN', body: text, projectItems: { nodes: [{ id: `item-${number}`, project: { number: 2 }, fieldValues: { nodes: values(fields) } }] }, subIssues: { nodes: cars }, id: `node-${number}` });
const closed = (from, n) => Array.from({ length: n }, (_, i) => ({ number: from + i, state: 'CLOSED' }));
const T1351 = () => issue(1351, body({ name: 'Ambulance #4', version: '0.5.26', state: 'running', kind: 'ambulance' }), { 'Train state': 'running', Status: 'Done', Version: '0.5.26' }, closed(1352, 15));

function fakeGh(state, log) {
  const fields = [
    { id: FIELDS['Train state'], name: 'Train state', options: ['draft', 'ready', 'running', 'arrived', 'closed'].map((n) => ({ id: `ts-${n}`, name: n })) },
    { id: FIELDS.Signal, name: 'Signal', options: ['🟢', '🔴', '🚑'].map((n) => ({ id: `sig-${n}`, name: n })) },
  ];
  return (args, input) => {
    const q = (args.find((a) => String(a).startsWith('query=')) ?? '').slice(6);
    // #2216: readAll over REST.
    const rest = restTrains({ board: state.issues() })(args);
    if (rest != null) return rest;
    if (q.includes('fields(first: 100)')) return JSON.stringify({ data: { node: { fields: { nodes: fields } } } });
    if (carsAsked(q)) return carsSaid([]);
    const said = issueGh(args, (n) => state.issues().find((i) => i.number === n) ?? null);
    if (said != null) return said;
    if (q.includes('issue(number:')) {
      const n = Number(q.match(/issue\(number: (\d+)\)/)[1]);
      return JSON.stringify({ data: { repository: { issue: state.issues().find((i) => i.number === n) } } });
    }
    if (q.startsWith('mutation') && state.boardDown) throw new Error('HTTP 502: the board write failed');
    if (q.startsWith('mutation')) return log.push(['mutation', q]), '{}';
    if (args[0] === 'api' && args[1] === 'user') return accountSaid('example-owner');
    if (args[0] === 'api' && args[1] === '--paginate') {
      const n = Number(args[2].match(/issues\/(\d+)\/comments/)[1]);
      const comments = state.comments[n] ?? [];
      return args.at(-1).includes('split') ? comments.map((c) => c.body.split('\n')[0]).join('\n') : commentsSaid(comments);
    }
    if (args[0] === 'issue' && args[1] === 'comment') {
      const n = Number(args[2]);
      state.comments[n] = [...(state.comments[n] ?? []), { id: 100 + n, login: 'example-owner', body: input }];
      return log.push(['comment', n, input]), COMMENTED;
    }
    if (args[0] === 'issue' && args[1] === 'edit') return log.push(['edit', Number(args[2]), input]), '';
    if (args[0] === 'api' && args.includes('PATCH')) return log.push(['patch', args[3]]), '';
    throw new Error(`unexpected gh ${args.join(' ').slice(0, 120)}`);
  };
}

test('#1421 planted: an arrival pushes once, a dry run prints it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arrival-1421-'));
  try {
    const state = { issues: () => [T1351()], comments: { 1351: [{ id: 1, login: 'example-owner', body: `${RETRO}\n\n### Went well` }] } };
    const log = [];
    const sent = [];
    let up = true;
    const notify = (m) => (up ? (m.startsWith('🏁') && sent.push(m), true) : false);
    let manual = false;
    const manualImpl = async (n) => (n === 1351 ? manual : assert.fail(`asked about #${n}`));
    const go = (iso, post = true) => run({ post, now: at(iso), dir, gh: fakeGh(state, log), gate: () => ({ go: true, text: 'GO' }), ledger: () => ({ envs: { dev: { missing: [] }, prod: { missing: [] } } }), notify, manualImpl, conductor: () => ({ alive: true, said: 'alive' }), postImpl: async () => [] });
    const line = '🏁 #1351 🚑💉 Ambulance #4 arrived · v0.5.26.0 live · 15/15 cars';

    const dry = await go('2026-10-22T08:04:00Z', false);
    assert.deepEqual(dry.arrivals, [1351]);
    assert.ok(dry.warnings.includes(`#1351 arrives: --post pushes, once: ${line}`), dry.warnings.join('\n'));
    assert.deepEqual(sent, []);
    assert.equal(fs.existsSync(stateFile(dir)), false);

    const first = await go('2026-10-22T08:24:00Z');
    assert.deepEqual(first.arrivals, [1351]);
    assert.ok(log.some((l) => l[0] === 'edit' && l[1] === 1351 && /\*\*State:\*\* arrived/.test(l[2])), 'the arrival was written');
    assert.deepEqual(sent, [line]);
    assert.ok(first.warnings.includes(`#1351's arrival pushed: ${line}`));
    const saved = JSON.parse(fs.readFileSync(stateFile(dir), 'utf8'));
    assert.deepEqual(saved.arrivals, { 1351: { line, at: '2026-10-22T08:24:00.000Z', notifiedAt: '2026-10-22T08:24:00.000Z' } });
    assert.ok('idle' in saved, 'the idle memory is kept beside it');

    manual = true;
    const again = await go('2026-10-22T08:44:00Z');
    assert.deepEqual(again.arrivals, [1351]);
    assert.deepEqual(sent, [line], 'once');
    assert.ok(again.warnings.some((w) => /^#1351 arrives: its push was said at 2026-10-22T08:24:00.000Z, not again$/.test(w)));

    fs.rmSync(stateFile(dir));
    up = false;
    const down = await go('2026-10-22T09:04:00Z');
    assert.ok(down.warnings.includes(`#1351's arrival push reached no channel; the next tick tries again: ${line} · 🫵⛏️`), down.warnings.join('\n'));
    assert.deepEqual(sent, [line]);
    assert.equal(JSON.parse(fs.readFileSync(stateFile(dir), 'utf8')).arrivals[1351].notifiedAt, null);
    up = true;
    state.issues = () => [];
    await go('2026-10-22T09:24:00Z');
    assert.deepEqual(sent, [line, `${line} · 🫵⛏️`], 'tried again on the next tick, with no arrival in it');
    await go('2026-10-22T09:44:00Z');
    assert.equal(sent.length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#1421 the line moved, the board write failed: the push still goes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arrival-board-1421-'));
  try {
    const state = { boardDown: true, issues: () => [T1351()], comments: { 1351: [{ id: 1, login: 'example-owner', body: RETRO }] } };
    const log = [];
    const sent = [];
    const notify = (m) => (m.startsWith('🏁') && sent.push(m), true);
    const r = await run({ post: true, now: at('2026-10-22T08:24:00Z'), dir, gh: fakeGh(state, log), gate: () => ({ go: true, text: 'GO' }), ledger: () => ({ envs: { dev: { missing: [] }, prod: { missing: [] } } }), notify, manualImpl: async () => false, conductor: () => ({ alive: true, said: 'alive' }), postImpl: async () => [] });
    assert.deepEqual(r.arrivals, [], 'not counted arrived this tick: the write failed');
    assert.ok(log.some((l) => l[0] === 'edit' && l[1] === 1351 && /\*\*State:\*\* arrived/.test(l[2])), 'the line moved');
    assert.deepEqual(sent, ['🏁 #1351 🚑💉 Ambulance #4 arrived · v0.5.26.0 live · 15/15 cars']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: #756, a train set arrived by hand before the kicked tick is recorded once, and no past train after the update
test('#756 planted: a train set arrived by hand between two ticks gets its arrival, its push and the re-export', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arrival-756-'));
  try {
    const as = (s) => issue(1351, body({ name: 'Ambulance #4', version: '0.5.26', state: s, kind: 'ambulance' }), { 'Train state': s, Status: s === 'arrived' ? 'Done' : 'Todo', Version: '0.5.26' }, closed(1352, 15));
    const old = issue(1162, body({ name: 'Reader Bugs', version: '0.5.21', state: 'arrived' }), { 'Train state': 'arrived', Status: 'Done', Version: '0.5.21' }, []);
    const state = { issues: () => [old], comments: {} };
    const log = [];
    const sent = [];
    const notify = (m) => (m.startsWith('🏁') && sent.push(m), true);
    const go = (iso, post = true) => run({ post, now: at(iso), dir, gh: fakeGh(state, log), gate: () => ({ go: true, text: 'GO' }), ledger: () => ({ envs: { dev: { missing: [] }, prod: { missing: [] } } }), notify, manualImpl: async () => false, conductor: () => ({ alive: true, said: 'alive' }), postImpl: async () => [] });

    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(stateFile(dir), JSON.stringify({ idle: null }));
    await go('2026-11-08T16:44:00Z');
    assert.deepEqual(sent, [], 'the first tick after the update: a past train is never pushed again');
    assert.equal(newestArrival(stateFile(dir)), -Infinity);

    state.issues = () => [old, as('ready')];
    await go('2026-11-08T17:04:00Z');
    assert.deepEqual(JSON.parse(fs.readFileSync(stateFile(dir), 'utf8')).onTheWay, [1351], 'started on this tick: on the way');

    state.issues = () => [old, as('arrived')];
    const dry = await go('2026-11-08T17:17:00Z', false);
    assert.deepEqual([dry.arrivals, sent], [[], []]);
    const kicked = await go('2026-11-08T17:17:33Z');
    assert.deepEqual(kicked.arrivals, [], 'the signal itself moved nothing');
    assert.ok(kicked.warnings.includes('#1351 (Ambulance #4 0.5.26) reads arrived, set by hand since the tick before: its arrival is recorded now'), kicked.warnings.join('\n'));
    assert.deepEqual(sent, ['🏁 #1351 🚑💉 Ambulance #4 arrived · v0.5.26.0 live · 15/15 cars']);
    const saved = JSON.parse(fs.readFileSync(stateFile(dir), 'utf8'));
    assert.equal(saved.arrivals[1351].at, '2026-11-08T17:17:33.000Z');
    assert.equal('onTheWay' in saved, false);
    assert.equal(newestArrival(stateFile(dir)), Date.parse('2026-11-08T17:17:33Z'), "#605's re-export after the arrival reads it");

    await go('2026-11-08T17:24:00Z');
    assert.equal(sent.length, 1, 'once');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: #756, only a train on the way at the tick before counts, and one with an arrival saved is never recorded again
test('#756 arrivedByHand and onTheWay', () => {
  const t = (number, state) => ({ number, state });
  const trains = [t(1, 'arrived'), t(2, 'arrived'), t(3, 'arrived'), t(4, 'running'), t(5, 'ready'), t(6, 'draft'), t(7, 'closed')];
  assert.deepEqual(arrivedByHand(trains, null), []);
  assert.deepEqual(arrivedByHand(trains, { idle: null }), [], 'nothing saved: the first tick after the update');
  assert.deepEqual(arrivedByHand(trains, { onTheWay: [1, 2, 4, 7], arrivals: { 2: { at: 'x' } } }).map((x) => x.number), [1]);
  assert.deepEqual(arrivedByHand(trains, { onTheWay: 'nonsense' }), []);
  assert.deepEqual(onTheWay(trains, [trains[3]]), [5]);
  assert.deepEqual(onTheWay(trains, []), [4, 5]);
});

test('#1421 the idle push carries no markdown', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idle-1421-'));
  try {
    const arrived = issue(1351, body({ name: 'Ambulance #4', version: '0.5.26', state: 'arrived', kind: 'ambulance' }), { 'Train state': 'arrived', Status: 'Done', Version: '0.5.26' }, closed(1352, 15));
    const state = { issues: () => [arrived], comments: {} };
    const log = [];
    const sent = [];
    const r = tick({ post: true, now: at('2026-10-22T08:18:00Z'), dir, gh: fakeGh(state, log), notify: (m) => (sent.push(m), true), conductor: () => ({ alive: true, said: 'alive' }) });
    assert.equal(r.outcome, 'idle');
    assert.deepEqual(sent, ["Train dispatcher: idle: no ready train (the last train, #1351 (Ambulance #4 0.5.26), has arrived). Nothing starts until a train's State: line says ready."]);
    const comment = log.find((l) => l[0] === 'comment' && l[1] === 1351);
    assert.match(comment[2], /\*\*State:\*\* line says ready/, 'the comment keeps its markdown');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const T1351_MOVED = { number: 1351, kind: 'ambulance', shortName: 'Ambulance #4', version: '0.5.26' };
const CARS_15 = () => ({ done: 15, total: 15 });
const PLAIN_1351 = '🏁 #1351 🚑💉 Ambulance #4 arrived · v0.5.26.0 live · 15/15 cars';

test('#1451 the arrival is saved before its manual reading, and a killed signal still pushes it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arrival-1451-'));
  try {
    const file = stateFile(dir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ idle: { said: 'kept' } }));
    let seen = null;
    await arrivalStep([T1351_MOVED], { post: true, file, notify: () => true, now: at('2026-10-22T08:24:00Z'), cars: CARS_15, manualBudgetMs: 60_000, manualImpl: async () => {
      seen = JSON.parse(fs.readFileSync(file, 'utf8'));
      throw new Error('killed');
    } });
    assert.deepEqual(seen.arrivals, { 1351: { line: PLAIN_1351, at: '2026-10-22T08:24:00.000Z', notifiedAt: null, provisional: true } }, 'saved before the reading');
    assert.deepEqual(seen.idle, { said: 'kept' }, 'beside what the file held');

    fs.writeFileSync(file, JSON.stringify(seen));
    const sent = [];
    const next = await arrivalStep([], { post: true, file, notify: (m) => (sent.push(m), true), now: at('2026-10-22T08:44:00Z'), cars: CARS_15, manualImpl: async () => assert.fail('no train to read') });
    assert.deepEqual(sent, [PLAIN_1351], 'the next tick says it, unmarked');
    assert.ok(next.includes(`#1351's arrival pushed: ${PLAIN_1351}`), next.join('\n'));
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).arrivals, { 1351: { line: PLAIN_1351, at: '2026-10-22T08:24:00.000Z', notifiedAt: '2026-10-22T08:44:00.000Z' } });
    await arrivalStep([], { post: true, file, notify: (m) => (sent.push(m), true), now: at('2026-10-22T09:04:00Z'), cars: CARS_15 });
    assert.equal(sent.length, 1, 'once');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#1451 the manual reading: marked in time, unmarked past the budget', { timeout: 10_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arrival-budget-1451-'));
  try {
    const file = stateFile(dir);
    const sent = [];
    const notify = (m) => (sent.push(m), true);
    await arrivalStep([T1351_MOVED], { post: true, file, notify, now: at('2026-10-22T08:24:00Z'), cars: CARS_15, manualImpl: async () => true });
    assert.deepEqual(sent, [`${PLAIN_1351} · 🫵⛏️`]);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).arrivals[1351], { line: `${PLAIN_1351} · 🫵⛏️`, at: '2026-10-22T08:24:00.000Z', notifiedAt: '2026-10-22T08:24:00.000Z' });

    fs.rmSync(file);
    sent.length = 0;
    const hung = await arrivalStep([T1351_MOVED], { post: true, file, notify, now: at('2026-10-22T08:24:00Z'), cars: CARS_15, manualBudgetMs: 5, manualImpl: () => new Promise(() => {}) });
    assert.deepEqual(sent, [PLAIN_1351], 'pushed without the mark');
    assert.ok(hung.some((w) => /^#1351's manual steps were not read within 0 s: its arrival push goes without the mark$/.test(w)), hung.join('\n'));

    fs.rmSync(file);
    sent.length = 0;
    const asked = [];
    const T1352 = { number: 1352, kind: 'cart', shortName: 'Loose Ends', version: '0.5.26.1' };
    await arrivalStep([T1351_MOVED, T1352], { post: true, file, notify, now: at('2026-10-22T08:24:00Z'), cars: CARS_15, manualBudgetMs: 5, manualImpl: (n) => (asked.push(n), new Promise(() => {})) });
    assert.deepEqual(asked, [1351], 'no reading started past the budget');
    assert.deepEqual(sent, [PLAIN_1351, '🏁 #1352 🛒 Loose Ends arrived · v0.5.26.1 live · 15/15 cars']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: a push turned off is said once and never retried; a refused setting is a failed try, pending until it reads (#597)
test('#597 no push channel is off, never a failed delivery; a channel whose settings fail stays pending', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arrival-597-'));
  writeUi({ notifications: 'all' }, dir);
  try {
    const file = stateFile(dir);
    const out = path.join(dir, 'pushed.txt');
    // #2378: off is the owner's empty command; an absent one is handed to a conductor, and with none it is retried.
    const env = { PATH: process.env.PATH, HOME: dir, WATCHDOG_NOTIFY_CMD: '' };
    const notify = (m) => notifyCmd(m, { env });
    const step = (iso, trains = []) => arrivalStep(trains, { post: true, file, notify, now: at(iso), cars: CARS_15, manualImpl: async () => false });

    const off = await step('2026-10-22T08:24:00Z', [T1351_MOVED]);
    assert.ok(off.includes(`#1351's arrival: no push channel: off, or held by the notifications level, not pushed and not retried: ${PLAIN_1351}`), off.join('\n'));
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).arrivals[1351].notifiedAt, '2026-10-22T08:24:00.000Z');
    env.WATCHDOG_NOTIFY_CMD = `cat >> ${out}`;
    await step('2026-10-22T08:44:00Z');
    assert.equal(fs.existsSync(out), false, 'not retried once a channel appears');

    fs.rmSync(file);
    env.WATCHDOG_NOTIFY_CMD = 'refused\nvalue';
    const down = await step('2026-10-22T09:04:00Z', [T1351_MOVED]);
    assert.ok(down.includes(`#1351's arrival push reached no channel; the next tick tries again: ${PLAIN_1351}`), down.join('\n'));
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).arrivals[1351].notifiedAt, null);
    env.WATCHDOG_NOTIFY_CMD = `cat >> ${out}`;
    const up = await step('2026-10-22T09:24:00Z');
    assert.ok(up.includes(`#1351's arrival pushed: ${PLAIN_1351}`), up.join('\n'));
    assert.equal(fs.readFileSync(out, 'utf8'), PLAIN_1351);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: with no issue to post on and push off, the idle notice is said once, not retried each tick (#597)
test('#597 the idle notice: push off is said once, a failed push is tried again', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'signal-597-'));
  try {
    const state = { issues: () => [], comments: {} };
    let pushed = null;
    let tries = 0;
    const run = () => tick({ post: true, gh: fakeGh(state, []), gate: () => ({ go: true, text: 'GO' }), dir, notify: () => (tries++, pushed), now: new Date('2026-10-09T18:00:00Z') });

    const off = run();
    assert.equal(off.outcome, 'idle');
    assert.ok(off.warnings.includes('the idle notice: no push channel: off, or held by the notifications level, and no issue to post it on; said once'), off.warnings.join('\n'));
    assert.ok(!run().warnings.some((w) => /idle notice/.test(w)));
    assert.equal(tries, 1, 'not tried again');

    fs.rmSync(stateFile(dir));
    pushed = false;
    assert.ok(run().warnings.includes('the idle notice reached no channel; the next tick tries again'));
    pushed = true;
    run();
    assert.equal(tries, 3, 'a failed channel is tried again');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: a named deployment's push carries its name to notify.sh (#596)
test('#596 the push runs with the deployment named', () => {
  assert.deepEqual(repoEnv(() => ({ repoOwner: 'o', repoName: 'r', deployment: 'rt-rehearsal-2' })), { RT_REPO_OWNER: 'o', RT_REPO_NAME: 'r', RT_DEPLOYMENT: 'rt-rehearsal-2' });
  assert.deepEqual(repoEnv(() => ({ repoOwner: 'o', repoName: 'r', deployment: null })), { RT_REPO_OWNER: 'o', RT_REPO_NAME: 'r' });
  assert.deepEqual(repoEnv(() => { throw new Error('no config'); }), {});
});
