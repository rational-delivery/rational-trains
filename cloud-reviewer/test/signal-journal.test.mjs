// @ts-check
// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { trainInputRow, trainStateRow } from '../../quality/journal.mjs';
import { coveredOf, digestOf, grantValue } from '../../train/plan-digest.mjs';
import { querySync } from '../../quality/journal-sync.mjs';
import { record } from '../../quality/record.mjs';
import { statusEvent } from '../../quality/statuses.mjs';
import { arrivalManual, trainArrivalLine } from '../../train/arrival.mjs';
import { makeUpOf } from '../../train/dispatch.mjs';
import { lintMakeUp } from '../../train/plan-lint.mjs';
import { carsDone, FIELDS, moveAnswer, readTrain, setState, tick, trainOf } from '../../train/signal.mjs';
import { snapshotNow } from '../../train/status/snapshot-now.mjs';
import { stateDir } from '../../lib/files.mjs';
import { openDatabase } from '../../lib/sqlite.mjs';
import { insertRows, readyJournal } from '../../quality/sqlite-journal.mjs';
import { REPO } from '../../lib/test-names.mjs';
import { restTrains } from '../../ci/test/fixtures/rest-trains.mjs';

// No board for every case here; an unset number falls back to the checkout's own file, so `none` says it outright.
process.env.RT_BOARD_NUMBER = 'none';

const SIGNAL = fileURLToPath(new URL('../../train/signal.mjs', import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'signal-journal-'));
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

const GO = "## Before the start: the owner's go\n\n- [x] **Authority** as below.\n- [x] **Lanes: 2.**";
const TABLE = ['| # | car | depends on | touches | lane | status |', '|---|---|---|---|---|---|', '| 1 | #9801: one | — | `a.mjs` | A | ⏳ |', '| 2 | #9802: two | #9999 | `b.mjs` | B | ⏳ |'].join('\n');
/** @param {{ state: string, version: string, name: string, extra?: string }} o */
const body = ({ state, version, name, extra = '' }) => [`**Short name:** ${name}`, `**Version:** ${version}`, `**State:** ${state}`, '', GO, '', extra].join('\n');
/** @param {string} state */
const before = (state) => ({ number: 9707, title: 'Autopilot train: Before 0.7.19', state: state === 'closed' ? 'CLOSED' : 'OPEN', body: body({ state, version: '0.7.19', name: 'Before' }), cars: [9708] });
const next = (state = 'ready') => ({ number: 9800, title: 'Autopilot train: Next 0.7.20', body: body({ state, version: '0.7.20', name: 'Next', extra: TABLE }), cars: [9801, 9802] });
const cars = [9708, 9801, 9802, 9999].map((number) => ({ number, title: `car ${number}`, body: '**Developer effort:** medium\n**Size:** about 80 code lines' }));

/** @param {number} train @param {string} state @param {string} version @param {string} name */
const row = (train, state, version, name) => ({ train_issue: String(train), state, state_at: '2026-11-01T10:00:00Z', kind: 'standard', short_name: name, version });
/** @param {number} issue @param {string} stage @param {string} [ts] */
const ev = (issue, stage, ts = '2026-11-02T10:00:00Z') => ({ detail: `#${issue}`, stage, ts });
const INDEX = [row(9707, 'arrived', '0.7.19', 'Before'), row(9800, 'ready', '0.7.20', 'Next')];
const DONE_9999 = ev(9999, 'status_done');

/** @param {{ trains?: any[], events?: any[] }} [o] */
function journal({ trains = INDEX, events = [DONE_9999] } = {}) {
  /** @type {string[]} */
  const reads = [];
  /** @param {string} sql */
  const read = (sql) => {
    reads.push(sql);
    if (sql.includes('.trains_latest`')) return trains;
    if (sql.includes('.car_events_latest`')) return events.filter((e) => sql.includes(`'${e.detail}'`));
    throw new Error(`unexpected SQL: ${sql.slice(0, 80)}`);
  };
  return { read, reads };
}

const recorder = (/** @type {{ ok: boolean, error?: string }} */ answer = { ok: true }) => {
  /** @type {any[]} */
  const rows = [];
  return { rows, write: async (/** @type {any} */ t) => (rows.push(...(t.trains ?? [])), answer) };
};

const scopes = () => Object.assign(new Error("Command failed: gh api graphql\ngh: Your token has not been granted the required scopes to execute this query. The 'projectItems' field requires one of the following scopes: ['read:project'], but your token has only been granted the: ['gist', 'read:org', 'repo', 'workflow'] scopes. (INSUFFICIENT_SCOPES)"), { status: 1 });
const BOARD_WORDS = /projectItems|projectv2/i;

/** @param {any[]} issues @param {{ comments?: Record<number, string[]> }} [o] */
function github(issues, { comments = {} } = {}) {
  /** @type {string[]} */
  const log = [];
  const byNumber = new Map([...cars, ...issues].map((i) => [i.number, { state: 'OPEN', cars: [], ...i }]));
  /** @param {any} i */
  const node = (i) => ({ id: `I_${i.number}`, number: i.number, title: i.title, state: i.state, body: i.body, repository: { nameWithOwner: REPO }, milestone: { title: 'Phase 5' }, labels: { nodes: [{ name: 'P2' }, { name: 'rational-trains' }] }, subIssues: { nodes: i.cars.map((/** @type {number} */ n) => ({ number: n, state: byNumber.get(n)?.state ?? 'OPEN', body: '' })) } });
  const titled = (/** @type {any} */ i, /** @type {string} */ state) => i.title.startsWith('Autopilot') && i.state === state;
  /** @param {string[]} args @param {string} [input] */
  const gh = (args, input) => {
    const line = args.join(' ');
    log.push(line);
    if (args[0] === 'project' || BOARD_WORDS.test(line)) throw scopes();
    const q = String(args.find((a) => a.startsWith('query=')) ?? '').slice(6);
    // #2216: the trains, the title searches, the blockers and the sub-issues over REST.
    const all = [...byNumber.values()];
    const rest = restTrains({ open: all.filter((i) => titled(i, 'OPEN')).map(node), closed: all.filter((i) => titled(i, 'CLOSED')).map(node), issues: all.map(node) })(args);
    if (rest != null) return rest;
    const one = q.match(/\{ issue\(number: (\d+)\) \{ (number title|subIssues)/);
    if (one) return JSON.stringify({ data: { repository: { issue: byNumber.has(Number(one[1])) ? node(byNumber.get(Number(one[1]))) : null } } });
    if (q.includes('issueOrPullRequest')) {
      const repository = Object.fromEntries([...q.matchAll(/([ci]\d+): issueOrPullRequest\(number: (\d+)\)/g)].map(([, alias, n]) => [alias, byNumber.has(Number(n)) ? node(byNumber.get(Number(n))) : null]));
      const t = q.match(/t: issue\(number: (\d+)\)/);
      return JSON.stringify({ data: { repository: { ...repository, ...(t ? { t: { milestone: { title: 'Phase 5' } } } : {}) } } });
    }
    if (args[0] === 'api' && args[1] === '--paginate' && args[2].endsWith('/comments?per_page=100')) {
      if (String(args.at(-1)).includes('login')) return '';
      return (comments[Number(args[2].match(/issues\/(\d+)\//)?.[1])] ?? []).join('\n');
    }
    if (args[0] === 'issue' && args[1] === 'edit') return ((byNumber.get(Number(args[2])).body = input), '');
    if (args[0] === 'issue' && args[1] === 'comment') return 'https://github.test/comment';
    if (args[0] === 'api' && args[1] === 'user') return 'me';
    if (args[0] === 'api' && String(args[1]).endsWith('/collaborators')) return 'me\n';
    if (args[0] === 'pr' && args[1] === 'list') return '[]';
    throw new Error(`unexpected gh ${line.slice(0, 160)}`);
  };
  return { gh, log, byNumber };
}

const go = () => ({ go: true, text: 'GO' });
/** @param {ReturnType<typeof github>} w @param {ReturnType<typeof journal>} j @param {Record<string, any>} [over] */
const tickOf = (w, j, over = {}) => tick({ gh: w.gh, read: j.read, gate: go, dir, notify: () => true, pause: () => {}, ...over });
const failing = (/** @type {any} */ r) => r.conditions.filter((/** @type {any} */ c) => !c.ok).map((/** @type {any} */ c) => c.id);
const textOf = (/** @type {any} */ r, /** @type {string} */ id) => r.conditions.find((/** @type {any} */ c) => c.id === id)?.text ?? '';
/** @param {string[]} log */
const noBoard = (log) => assert.deepEqual(log.filter((l) => BOARD_WORDS.test(l) || /addProjectV2ItemById/.test(l) || l.startsWith('project ')), []);

// protects: rt#212: a real SQLite file answers the index and the Status, not only the stand-in
test('#212: on the SQLite journal, a ready train is green, then held as started once its Status is In Progress', async (t) => {
  const saved = { project: process.env.RT_GCP_PROJECT, off: process.env.RT_QUALITY_OFF };
  t.after(() => {
    process.env.RT_GCP_PROJECT = saved.project;
    process.env.RT_QUALITY_OFF = saved.off;
  });
  process.env.RT_GCP_PROJECT = 'none';
  delete process.env.RT_QUALITY_OFF;
  const source = 'signal-journal-test';
  const plan = coveredOf(new Map());
  const said = (/** @type {string} */ input, /** @type {string} */ value) => trainInputRow({ train: 9800, input, value, saidAt: '2026-11-02T09:00:00Z' });
  const wrote = await record({
    trains: [trainStateRow({ train: 9707, state: 'arrived', version: '0.7.19', shortName: 'Before', source }), trainStateRow({ train: 9800, state: 'ready', version: '0.7.20', shortName: 'Next', source })],
    train_inputs: [said('go_edit', 'E1'), said('go_grant:E1', grantValue({ digest: digestOf(plan), at: '2026-11-02T08:00:00Z', by: 'owner' })), said('go_plan:E1', JSON.stringify(Object.fromEntries(plan)))],
    car_events: [statusEvent({ issue: 9999, status: 'Done', ts: '2026-11-02T10:00:00Z', source })],
  });
  assert.equal(wrote.ok, true, JSON.stringify(wrote));
  const w = github([before('arrived'), next()]);
  const green = tick({ gh: w.gh, gate: go, dir, notify: () => true });
  assert.equal(green.outcome, 'green', green.line);
  assert.equal(green.train, 9800);
  assert.equal((await record({ car_events: [statusEvent({ issue: 9800, status: 'In Progress', ts: '2026-11-03T09:00:00Z', source })] })).ok, true);
  const started = tick({ gh: w.gh, gate: go, dir, notify: () => true });
  assert.equal(started.outcome, 'red');
  assert.match(textOf(started, '1'), /#9800 \(Next 0\.7\.20\) says ready, but its Status is In Progress: it has started/);
  noBoard(w.log);
});

// protects: rt#212: with no board the journal's index finds the trains, and green needs nothing more
test('#212: a ready train with nothing running is green, found in the journal, with no board call', () => {
  const w = github([before('arrived'), next()]);
  const j = journal();
  const r = tickOf(w, j);
  assert.equal(r.line, "#9800 🟢 green: Next 0.7.20 may start (the owner's go and all six conditions hold)");
  assert.equal(r.saw, 'ready, lowest version first: #9800 (Next 0.7.20); the signal is for #9800');
  assert.deepEqual(r.unposted, [], 'no Train Guard label exists with no board');
  assert.equal(j.reads.filter((s) => s.includes('car_events_latest')).length, 2, 'one Status read for the trains, one for what their cars depend on');
  noBoard(w.log);
});

// protects: a signal decided on a stale local copy of the index without saying so (#1336)
test('#1336: an index read from a stale local copy is said in the warnings; a fresh one says nothing', () => {
  const withCopy = (/** @type {any} */ journalOf) => {
    const j = journal();
    const read = (/** @type {string} */ sql) => { const rows = j.read(sql); return sql.includes('.trains_latest`') ? Object.defineProperty([...rows], 'journal', { value: journalOf }) : rows; };
    return tickOf(github([before('arrived'), next()]), { ...j, read });
  };
  const stale = withCopy({ store: 'sqlite', synced_at: '2026-11-01T09:00:00Z', stale: true, why: 'the local copy was last synced 2026-11-01T09:00:00Z, over 15 minutes ago' });
  assert.deepEqual(stale.warnings.filter((w) => /stale/.test(w)), ["!! the journal's trains were read from a stale local copy (the local copy was last synced 2026-11-01T09:00:00Z, over 15 minutes ago): a train's state may be behind"]);
  const fresh = withCopy({ store: 'sqlite', synced_at: '2026-11-01T09:00:00Z', stale: false, why: null });
  assert.deepEqual(fresh.warnings.filter((w) => /stale/.test(w)), []);
});

// protects: a synchronous read that drops its copy's age, or an older copy's bare rows refused (#1336)
test("#1336: querySync's rows carry the child's journal freshness, unseen by a comparison; a bare array of rows still reads", () => {
  const said = { store: 'sqlite', synced_at: '2026-11-20T10:00:00.000Z', stale: false, why: null };
  const child = (/** @type {unknown} */ line) => /** @type {any} */ (() => ({ status: 0, stdout: `${JSON.stringify(line)}\n`, stderr: '' }));
  const rows = querySync('SELECT 1', { spawn: child({ rows: [{ n: '1' }], journal: said }) });
  assert.deepEqual([rows, rows.journal], [[{ n: '1' }], said]);
  const bare = querySync('SELECT 1', { spawn: child([{ n: '1' }]) });
  assert.deepEqual([bare, bare.journal], [[{ n: '1' }], null]);
  assert.throws(() => querySync('SELECT 1', { spawn: child({ journal: said }) }), /not one JSON line of rows/);
});

// protects: rt#212: a running train, or a ready one the journal shows started, holds condition 1
test('#212: a running train holds condition 1, and so does a ready one whose Status is In Progress', () => {
  const running = tickOf(github([before('running'), next()]), journal({ trains: [row(9707, 'running', '0.7.19', 'Before'), INDEX[1]] }));
  assert.equal(running.outcome, 'red');
  assert.ok(failing(running).includes('1'));
  assert.match(textOf(running, '1'), /^#9707 \(Before 0\.7\.19\) is running \(not released yet: its Status is unset, not Done\)$/);

  const started = tickOf(github([before('arrived'), next()]), journal({ events: [DONE_9999, ev(9800, 'status_in_progress')] }));
  assert.deepEqual(failing(started), ['1']);
  assert.match(textOf(started, '1'), /says ready, but its Status is In Progress: it has started \(set its line with `--set-state 9800 running`\)/);
});

// protects: rt#212: released is the journal's status_done; with its retrospective the train arrives
test('#212: a released train (status_done) with its retrospective arrives, and --post writes its arrival row', async () => {
  const j = journal({ trains: [row(9707, 'running', '0.7.19', 'Before'), INDEX[1]], events: [DONE_9999, ev(9707, 'status_done')] });
  const retro = { comments: { 9707: ['A car landed.', '## Retrospective: train #9707 (Before, 0.7.19.0)'] } };
  const dry = tickOf(github([before('running'), next()], retro), j);
  assert.deepEqual([dry.outcome, dry.arrivals], ['green', [9707]]);
  assert.ok(dry.warnings.includes('#9707 (Before 0.7.19) arrives: its Status is Done and its retrospective is posted (a dry run: --post writes it)'), dry.warnings.join('\n'));

  const w = github([before('running'), next()], retro);
  const rec = recorder();
  const posted = tickOf(w, j, { post: true, write: rec.write });
  await posted.journal;
  assert.deepEqual(posted.arrivals, [9707]);
  assert.match(w.byNumber.get(9707).body, /^\*\*State:\*\* arrived$/m);
  assert.deepEqual(rec.rows.map((r) => [r.train_issue, r.state, r.from_state]), [[9707, 'arrived', 'running']]);
  noBoard(w.log);
});

// protects: rt#212: what a car depends on outside the train is finished by its journal Status
test('#212: a car depending on an issue whose Status is Done passes condition 4, and not before', () => {
  const done = tickOf(github([before('arrived'), next()]), journal());
  assert.match(textOf(done, '4'), /^what its cars depend on outside the train is finished: #9999$/);
  const open = tickOf(github([before('arrived'), next()]), journal({ events: [ev(9999, 'status_ready')] }));
  assert.deepEqual(failing(open), ['4']);
  assert.match(textOf(open, '4'), /#9999 \(Ready for Deployment\), not finished/);
});

// protects: rt#212: an unreadable journal is an unreadable signal (exit 1), never green, and asks GitHub nothing
test('#212: an unreadable journal throws before any gh call, and the script exits 1 with no light', () => {
  const w = github([before('arrived'), next()]);
  const down = () => {
    throw new Error('the journal could not be read: Access Denied');
  };
  assert.throws(() => tick({ gh: w.gh, read: down, gate: go, dir }), /the journal could not be read: Access Denied/);
  assert.deepEqual(w.log, []);

  const r = spawnSync(process.execPath, [SIGNAL, '--json'], { encoding: 'utf8', timeout: 120_000, env: { ...process.env, RT_BOARD_NUMBER: 'none' } });
  assert.equal(r.status, 1, r.stderr);
  const out = JSON.parse(r.stdout.trim().split('\n').at(-1) ?? '');
  assert.deepEqual([out.outcome, out.signal], ['error', null]);
  assert.match(out.line, /^signal unreadable: the journal's trains \(trains_latest, its write store\) could not be read after \d+\.\d s: the journal could not be read/);
});

// protects: rt#212: with no board the trains row is the index, so a move it did not record fails, and the tick repairs it
test('#212: --set-state with no board and a refused journal write exits 1; the next tick writes the row from the line', async () => {
  const w = github([before('arrived'), next('draft')]);
  const j = journal({ trains: [INDEX[0], row(9800, 'draft', '0.7.20', 'Next')] });
  const refused = recorder({ ok: false, error: 'busy' });
  const moved = await moveAnswer(9800, () => setState(9800, 'ready', { gh: w.gh, write: refused.write, read: j.read }));
  assert.deepEqual(moved, { code: 1, line: '== #9800: the State line moved; the journal, which is the index with no board, did not record it: run it again' });
  assert.match(w.byNumber.get(9800).body, /^\*\*State:\*\* ready$/m, 'the line is left as it is');
  assert.equal(refused.rows.length, 1);

  const rec = recorder();
  const later = tickOf(w, j, { post: true, write: rec.write });
  await later.journal;
  assert.ok(later.warnings.includes("#9800 (Next 0.7.20): the journal's trains said draft; a row from its line, ready, is written"), later.warnings.join('\n'));
  assert.deepEqual(rec.rows.map((r) => [r.train_issue, r.state, r.from_state, r.source]), [[9800, 'ready', 'draft', 'signal']]);
  const dry = tickOf(w, j);
  assert.ok(dry.warnings.includes("#9800 (Next 0.7.20): its State line says ready, but the journal's trains say draft (--post records its line)"));
  noBoard(w.log);
});

/** The index as each read finds it, the last one from then on. @param {any[][]} indexes */
function moving(...indexes) {
  const j = journal();
  /** @type {any[]} */
  const seen = [];
  const read = (/** @type {string} */ sql) => (sql.includes('.trains_latest`') ? (seen.push('index'), indexes.length > 1 ? indexes.shift() : indexes[0]) : j.read(sql));
  return { j: { ...j, read }, seen, pause: (/** @type {number} */ ms) => seen.push(ms) };
}
const DRAFT_9800 = row(9800, 'draft', '0.7.20', 'Next');

// protects: a second read that leaves out the previous train only the new row asks for, so the false red moves from J to 2 (integration)
test('[2616-9e497a] a row that lands during the one bounded pause is read with the previous train it needs', () => {
  const later = { number: 9900, title: 'Autopilot train: Later 0.7.21', state: 'CLOSED', body: body({ state: 'closed', version: '0.7.21', name: 'Later' }) };
  const past = [row(9707, 'closed', '0.7.19', 'Before'), row(9900, 'closed', '0.7.21', 'Later')];
  const m = moving([...past, DRAFT_9800], [...past, INDEX[1]]);
  const w = github([before('closed'), later, next()]);
  const r = tickOf(w, m.j, { pause: m.pause, owners: null });
  assert.ok(!failing(r).includes('J'), r.line);
  assert.match(textOf(r, '2'), /^the previous train, #9707 \(Before 0\.7\.19\), has arrived$/);
  assert.equal(m.seen.length, 3);
  assert.deepEqual([m.seen[0], m.seen[2]], ['index', 'index']);
  assert.ok(m.seen[1] > 0 && m.seen[1] <= 10_000, 'one short pause, between the two reads');
});

// protects: a false red on a second train that moves while the tick waits for the first (integration)
test('[2616-9e497a] a train that moves during the pause is read again too', () => {
  const m = moving([row(9707, 'running', '0.7.19', 'Before'), DRAFT_9800], INDEX);
  const w = github([before('arrived'), next('draft')]);
  const pause = () => { w.byNumber.get(9800).body = next('ready').body; };
  const r = tickOf(w, m.j, { pause, owners: null });
  assert.equal(r.train, 9800, r.line);
  assert.ok(!failing(r).includes('J'), r.line);
});

// protects: a false red when another train's Kind changes, line and row, while the tick waits (integration)
test('[2616-9e497a] a train whose Kind is recorded anew during the pause is read again too', () => {
  const m = moving([row(9707, 'running', '0.7.19', 'Before'), INDEX[1]], [INDEX[0], { ...INDEX[1], kind: 'ambulance' }]);
  const w = github([before('arrived'), next()]);
  const pause = () => { w.byNumber.get(9800).body = `**Kind:** ambulance\n${next().body}`; };
  const r = tickOf(w, m.j, { pause, owners: null });
  assert.equal(r.train, 9800, r.line);
  assert.ok(!failing(r).includes('J'), r.line);
});

// protects: every tick paying the pause, or a lasting disagreement waited on for ever (integration)
test('[2616-cd1630] two that agree are never waited on, and a lasting disagreement is waited on once, then red', () => {
  const agree = moving(INDEX);
  tickOf(github([before('arrived'), next()]), agree.j, { pause: agree.pause, owners: null });
  assert.deepEqual(agree.seen, ['index']);
  const lasting = moving([INDEX[0], DRAFT_9800]);
  const r = tickOf(github([before('arrived'), next()]), lasting.j, { pause: lasting.pause, owners: null });
  assert.equal(lasting.seen.length, 3);
  assert.deepEqual([r.outcome, failing(r)], ['red', ['J']]);
  assert.match(textOf(r, 'J'), /^#9800 \(Next 0\.7\.20\): its State line says ready, the journal draft: the body and the journal's row disagree/);
});

// protects: rt#1990: with a board the move the journal did not record fails too, its reason in the answer the dispatcher reads
test('#1990: with the board, the same refused journal write exits 1 and names the journal', async (t) => {
  t.after(() => {
    process.env.RT_BOARD_NUMBER = 'none';
  });
  process.env.RT_BOARD_NUMBER = '2';
  const issue = { id: 'I_9800', number: 9800, title: 'Autopilot train: Next 0.7.20', state: 'OPEN', body: next('draft').body, repository: { nameWithOwner: REPO }, projectItems: { nodes: [] }, subIssues: { nodes: [] } };
  /** @type {string[]} */
  const log = [];
  /** @param {string[]} args @param {string} [input] */
  const gh = (args, input) => {
    const q = String(args.find((a) => a.startsWith('query=')) ?? '').slice(6);
    log.push(q.slice(0, 40));
    if (q.includes('issue(number: 9800) { number title state body repository { nameWithOwner } id subIssues(first: 100)') || q.includes('issue(number: 9800) { projectItems(first: 10)')) return JSON.stringify({ data: { repository: { issue } } });
    if (args[0] === 'issue' && args[1] === 'edit') return ((issue.body = String(input)), '');
    if (q.includes('addProjectV2ItemById')) return JSON.stringify({ data: { addProjectV2ItemById: { item: { id: 'item-9800' } } } });
    if (q.includes('updateProjectV2ItemFieldValue')) return '{}';
    throw new Error(`unexpected gh ${args.join(' ').slice(0, 120)}`);
  };
  const fields = [{ id: FIELDS['Train state'], name: 'Train state', options: [{ id: 'ts-ready', name: 'ready' }] }];
  const warned = process.stderr.write;
  process.stderr.write = () => true;
  try {
    const moved = await moveAnswer(9800, () => setState(9800, 'ready', { gh, write: recorder({ ok: false, error: 'busy' }).write, board: 'PVT_test', fields }));
    assert.deepEqual(moved, { code: 1, line: '== #9800: the State line moved (put on the board); the journal did not record ready (busy): run it again' });
  } finally {
    process.stderr.write = warned;
  }
  assert.ok(log.some((q) => q.startsWith('mutation { addProjectV2ItemById')));
});

// protects: a row that waits for the board's writes, so the move outlasts the tick's one pause (integration)
test('[2616-9e497a] with the board, --set-state writes the row before it asks the board for anything', async (t) => {
  t.after(() => { process.env.RT_BOARD_NUMBER = 'none'; });
  process.env.RT_BOARD_NUMBER = '2';
  const fields = [{ id: FIELDS['Train state'], name: 'Train state', options: [{ id: 'ts-ready', name: 'ready' }] }];
  /** @param {boolean} refused */
  const move = async (refused) => {
    const issue = { id: 'I_9800', number: 9800, title: 'Autopilot train: Next 0.7.20', state: 'OPEN', body: next('draft').body, repository: { nameWithOwner: REPO }, projectItems: { nodes: [] }, subIssues: { nodes: [] } };
    /** @type {string[]} */
    const order = [];
    const gh = (/** @type {string[]} */ args) => {
      const q = String(args.find((a) => a.startsWith('query=')) ?? '');
      if (args[0] === 'issue') return (order.push('line'), '');
      if (!q.includes('mutation')) return JSON.stringify({ data: { repository: { issue } } });
      order.push('board');
      if (refused) throw new Error('HTTP 502');
      return JSON.stringify({ data: { addProjectV2ItemById: { item: { id: 'item-9800' } } } });
    };
    const write = async () => {
      await null;
      order.push('row');
      return { ok: true };
    };
    return { order, answer: await moveAnswer(9800, () => setState(9800, 'ready', { gh, write, board: 'PVT_test', fields, rowFirst: true })) };
  };
  const moved = await move(false);
  assert.deepEqual(moved, { order: ['line', 'row', 'board', 'board'], answer: { code: 0, line: '== #9800: draft -> ready (the State line; put on the board; the journal written)' } });
  const failed = await move(true);
  assert.equal(failed.answer.code, 1);
  assert.match(failed.answer.line, /^== #9800: the State line moved, the board did not \(.*502.*\); the journal written$/);
});

// protects: rt#212: a default `gh auth login` token, refused the board, runs every no-board path
test('#212: refused any board query, the signal, --set-state, --arrival and the make-up all succeed and never ask for the board', async () => {
  const w = github([before('arrived'), next()]);
  const j = journal({ events: [DONE_9999, ev(9707, 'status_done'), ev(9801, 'status_in_progress')] });
  assert.equal(tickOf(w, j).outcome, 'green');

  const rec = recorder();
  const moved = await moveAnswer(9800, () => setState(9800, 'running', { gh: w.gh, write: rec.write, read: j.read }));
  assert.deepEqual(moved, { code: 0, line: '== #9800: ready -> running (the State line; no board; the journal written)' });
  assert.match(w.byNumber.get(9800).body, /^\*\*State:\*\* running$/m);
  assert.deepEqual(rec.rows.map((r) => [r.train_issue, r.state, r.from_state]), [[9800, 'running', 'ready']]);

  const arrived = trainOf(readTrain(9707, { gh: w.gh }), { read: j.read });
  assert.equal(arrived.status, 'Done');
  assert.equal(trainArrivalLine(arrived, await arrivalManual(9707, { gh: w.gh, manualImpl: async () => ({ manual: false }), tokenImpl: () => 't' }), { cars: carsDone }), '🏁 #9707 🚅 Before arrived · v0.7.19.0 live · 0/1 cars');

  const repo = { head: () => 'f'.repeat(40), files: () => ['a.mjs'], resolve: () => 'e'.repeat(40), behind: () => 0, dateOf: () => null, changes: () => [], recent: () => [], version: () => '0.7.19.0' };
  const f = makeUpOf(9800, { gh: w.gh, repo, read: j.read });
  assert.deepEqual([f.cars[9801].status, f.cars[9802].status, f.cars[9801].onBoard], ['In Progress', null, false]);
  assert.deepEqual(f.outside, { 9999: { open: true, status: 'Done' } });
  assert.deepEqual(f.vehicles.map((v) => [v.number, v.state]), [[9707, 'arrived']]);
  const items = lintMakeUp(f).sections.flatMap((/** @type {any} */ s) => s.items.map((/** @type {any} */ i) => i.text)).join('\n');
  assert.doesNotMatch(items, /Roadmap board|board Status/);
  assert.match(items, /#9801 \(car 9801\): .*In Progress/);
  assert.match(items, /#9802 \(car 9802\): .*Todo/);
  noBoard(w.log);
});

const MOVED = '== #9800: ready -> running (the State line; no board; the journal written)';
const EVENTS_9800 = [DONE_9999, ev(9707, 'status_done'), ev(9801, 'status_in_progress')];

test('[1846-cc88c0] --set-state leaves a snapshot, in a temporary state folder, whose train row reads the new state', async () => {
  const w = github([before('arrived'), next()]);
  const home = fs.mkdtempSync(path.join(dir, 'home-'));
  const state = stateDir(home);
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, 'snapshot.json'), JSON.stringify({ schema: 3, at: '2026-11-29T12:24:00.000Z', by: 'heartbeat', trains: [{ train: 9800, state: 'ready' }] }));
  const db = openDatabase(path.join(state, 'journal.db'));
  let n = 0;
  const into = (/** @type {any[]} */ rows) => insertRows('trains', rows.map((r) => ({ ...r, repo: REPO })), { idOf: () => String((n += 1)), db });
  const env = { ...process.env, HOME: home, RT_GCP_PROJECT: 'none', RT_INBOX: `folder:${path.join(home, 'inbox')}`, WATCHDOG_NOTIFY_CMD: 'true' };
  try {
    readyJournal(db);
    into([trainStateRow({ train: 9800, state: 'ready', source: 'test', recordedAt: '2026-11-29T12:00:00.000Z', shortName: 'Next', version: '0.7.20' })]);
    const moved = await moveAnswer(9800, () => setState(9800, 'running', { gh: w.gh, write: async (/** @type {any} */ t) => (into(t.trains), { ok: true }), read: journal({ events: EVENTS_9800 }).read }), { refresh: () => snapshotNow({ env }) });
    assert.deepEqual(moved, { code: 0, line: MOVED });
  } finally {
    db.close();
  }
  const snap = JSON.parse(fs.readFileSync(path.join(state, 'snapshot.json'), 'utf8'));
  assert.deepEqual([snap.by, snap.trains.find((/** @type {any} */ t) => t.train === 9800)?.state], ['reader', 'running'], "snapshot.mjs --now's own write, from the journal's row");
});

test('[1846-b2d328] a refresh that fails is a warning line, and the state move still succeeds', async () => {
  const move = async (/** @type {() => Promise<string | null>} */ refresh, /** @type {{ ok: boolean, skipped?: boolean }} */ answer = { ok: true }) => {
    const w = github([before('arrived'), next()]);
    const r = await moveAnswer(9800, () => setState(9800, 'running', { gh: w.gh, write: async () => answer, read: journal({ events: EVENTS_9800 }).read }), { refresh });
    assert.match(w.byNumber.get(9800).body, /^\*\*State:\*\* running$/m, 'the line moved');
    return r;
  };
  const writer = (/** @type {string} */ name, /** @type {string} */ code) => {
    const file = path.join(fs.mkdtempSync(path.join(dir, 'writer-')), name);
    fs.writeFileSync(file, code);
    return file;
  };
  /** @type {string[]} */
  const said = [];
  const failing = writer('failing.mjs', "process.stderr.write('== snapshot: not written (disk full); nothing else is affected\\n'); process.exit(1);\n");
  assert.deepEqual(await move(() => snapshotNow({ writer: failing, say: (l) => said.push(l) })), { code: 0, line: MOVED, warning: 'the snapshot was not refreshed (not written (disk full); nothing else is affected); the next tick writes it' });
  assert.deepEqual(said, ['the snapshot was not refreshed (not written (disk full); nothing else is affected); the next tick writes it'], 'the line the CLI prints on stderr');
  const held = writer('held.mjs', "process.stderr.write(\"== snapshot: the heartbeat's snapshot by Rational Trains 9.9.9, written 1 min ago, is newer than this writer's 0.7.45: not written\\n\");\n");
  assert.match(String((await move(() => snapshotNow({ writer: held }))).warning), /^the snapshot was not refreshed \(the heartbeat's snapshot .*: not written\); the next tick writes it$/, 'exit 0 with nothing written is no refresh');
  assert.match(String((await move(() => snapshotNow({ writer: path.join(dir, 'no-such-writer.mjs') }))).warning), /^the snapshot was not refreshed \(.+\); the next tick writes it$/);
  assert.deepEqual(await move(() => Promise.reject(new Error('the writer crashed'))), { code: 0, line: MOVED, warning: 'the snapshot was not refreshed (the writer crashed); the next tick writes it' });
  const late = writer('late.mjs', "process.stderr.write(\"== snapshot: the journal was not read (query: 503); its trains are the previous snapshot's\\n\"); console.log('== snapshot: /s/snapshot.json');\n");
  assert.deepEqual(await move(() => snapshotNow({ writer: late })), { code: 0, line: MOVED, warning: "the snapshot was rewritten, but: the journal was not read (query: 503); its trains are the previous snapshot's" });
  const argv = path.join(dir, 'writer-argv.json');
  const asks = writer('asks.mjs', `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(argv)}, JSON.stringify(process.argv.slice(2))); console.log('== snapshot: /s/snapshot.json');\n`);
  assert.deepEqual(await move(() => snapshotNow({ writer: asks })), { code: 0, line: MOVED });
  assert.deepEqual(JSON.parse(fs.readFileSync(argv, 'utf8')), ['--now', '--fresh'], 'the move just written is read where it was written, never from a local copy pulled before it');
  let asked = 0;
  const off = await move(async () => ((asked += 1), null), { ok: true, skipped: true });
  assert.deepEqual([off, asked], [{ code: 0, line: '== #9800: ready -> running (the State line; no board; the journal off (RT_QUALITY_OFF))' }, 0], 'no journal, no refresh');
});
