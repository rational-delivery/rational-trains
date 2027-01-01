// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { planRoster } from '../../quality/project-fields.mjs';
import { append, query } from '../../quality/journal.mjs';
import { LATE_COLUMNS } from '../../quality/record.mjs';
import { withGoArm } from '../../quality/sync.mjs';
import { gateRunRow, goMarks, marksOf, writeGateRun } from '../../train/gate-row.mjs';
import { ingestInputs, onceEach, readRoad, STATE_FILE } from '../../train/ingest.mjs';
import { goVerdict } from '../../train/plan-digest.mjs';
import { bugFixSql, carNoteRefusal, markRefusal, newestBugFix } from '../../train/queue-notes.mjs';
import { releaseCar } from '../../train/release-queue.mjs';
import { armOf, CAR_LINES, carLines, carLineValues, effectiveValues, EXIT, settingsColumns, startCheck } from '../../train/settings.mjs';
import { productRoot, systemPrefix } from '../../lib/system-root.mjs';
import { restTrains } from './fixtures/rest-trains.mjs';
import { carsAsked, carsSaid } from './fixtures/issue-gh.mjs';

process.env.RT_GCP_PROJECT = 'none';

const GATE = fileURLToPath(new URL('../../train/gate.sh', import.meta.url));
const read = (/** @type {string} */ file) => fs.readFileSync(path.join(productRoot(), file), 'utf8');
const columns = (/** @type {string} */ table) => JSON.parse(read(`${systemPrefix()}quality/schema/${table}.json`));
const tmp = (/** @type {string} */ name) => fs.mkdtempSync(path.join(os.tmpdir(), `marking-1739-${name}-`));
const DEFAULTS = { developerEffort: 'high', reviewEffort: 'high', reviewers: ['sonnet'], runsAlone: false, reviewRounds: 2, developerModel: 'claude-opus-5-5', conductorModel: 'claude-opus-5-5' };
const INHERITED = Object.freeze({ ...DEFAULTS, reviewers: ['sonnet', 'codex'] });
const OPT_OUT = 'none: a cloud permission only';

test('[1739-08ee5f] the Bug fix and Locked test lines: read whole, refused at the gate, never printed among its settings', () => {
  assert.deepEqual([CAR_LINES.bugFix, CAR_LINES.lockedTest], ['Bug fix', 'Locked test']);
  assert.deepEqual(carLines('**Bug fix:** yes\n**Locked test:** none:  a cloud   permission only.', 1).set, { bugFix: true, lockedTest: OPT_OUT });
  assert.deepEqual(carLines('**Bug fix:** no', 1), { set: {}, refused: [] }, 'no, as no line: not a fix');
  for (const [line, key] of [['**Bug fix:** maybe', 'bugFix'], ['**Bug fix:** Yes', 'bugFix'], ['**Locked test:** none: too short', 'lockedTest'], ['**Locked test:** none:', 'lockedTest'], ['**Locked test:** locked', 'lockedTest']]) {
    assert.deepEqual(carLines(line, 1).refused.map((r) => r.key), [key], line);
    const stop = startCheck({ car: 7, carBody: line, defaults: DEFAULTS, env: {} });
    assert.equal(stop.code, EXIT.stop, line);
    assert.match(stop.lines[0], new RegExp(`^settings: REFUSED #7's \\*\\*${CAR_LINES[key]}:\\*\\* line says`), line);
  }
  const go = startCheck({ car: 8, carBody: `**Bug fix:** yes\n**Locked test:** ${OPT_OUT}`, defaults: DEFAULTS, env: {} });
  assert.equal(go.code, EXIT.go);
  assert.deepEqual(go.marks, { bugFix: true, lockedTest: OPT_OUT });
  assert.match(go.lines[0], /, feature flag none \(default\)$/, 'the printed settings as before');
  assert.doesNotMatch(go.lines.join('\n'), /bug fix|locked test/i);
});

// protects: the journal's car rows and its cars columns, as §1 and §6 name them
test('[1739-08ee5f] journalled as car:<n>:bug_fix and car:<n>:locked_test, and the cars row gains set_bug_fix and set_locked_test', async () => {
  assert.deepEqual([carLineValues('', 9).bugFix, carLineValues('', 9).lockedTest], ['no', 'none'], 'a bug fix said from the first read, `no` included');
  assert.deepEqual([carLineValues(`**Bug fix:** yes\n**Locked test:** ${OPT_OUT}`, 9).bugFix, carLineValues(`**Locked test:** ${OPT_OUT}`, 9).lockedTest], ['yes', OPT_OUT]);
  assert.equal(carLineValues('**Bug fix:** maybe', 9).bugFix, 'refused');

  const train = ['**Kind:** standard', '**Version:** 0.9.39.', '**State:** draft.', '', "## Before the start: the owner's go", '', '- [x] **Box 1** as below.'].join('\n');
  const cars = [{ number: 9738, body: '**Bug fix:** yes' }, { number: 9739, body: `**Bug fix:** yes\n**Locked test:** ${OPT_OUT}` }, { number: 9740, body: '## What' }];
  const gh = (/** @type {string[]} */ args) => {
    const q = args.find((a) => a.startsWith('query=')) ?? '';
    if (carsAsked(q)) return carsSaid(cars.map((s) => ({ number: s.number, state: 'OPEN', body: s.body })));
    // #2216: readAll over REST.
    return restTrains({ board: [{ number: 1739, title: 'Autopilot train: #1739', body: train, state: 'OPEN', projectItems: { nodes: [] }, subIssues: { nodes: [] } }] })(args) ?? '{}';
  };
  const file = path.join(tmp('ingest'), STATE_FILE);
  const { written } = await ingestInputs({ read: () => readRoad({ gh: onceEach(gh), board: 'PVT_test' }), file, write: async () => {}, latest: async () => [], now: () => new Date('2026-11-27T10:00:00Z') });
  assert.deepEqual(written.filter((v) => /^car:\d+:(?:bug_fix|locked_test)$/.test(v.input)).map((v) => `${v.input} ${v.value}`), ['car:9738:bug_fix yes', 'car:9739:bug_fix yes', `car:9739:locked_test ${OPT_OUT}`, 'car:9740:bug_fix no']);

  const row = (/** @type {number} */ car, /** @type {string} */ body) => settingsColumns({ car, carBody: body, defaults: DEFAULTS });
  assert.deepEqual([row(9738, '**Bug fix:** yes').set_bug_fix, row(9738, '**Bug fix:** yes').set_locked_test, row(9738, '**Bug fix:** yes').set_by_issue], [true, 'locked', 'bug_fix']);
  assert.deepEqual([row(9740, '').set_bug_fix, row(9740, '').set_locked_test, row(9740, '').set_by_issue], [false, null, '']);
  assert.deepEqual([row(9740, '**Bug fix:** maybe').set_bug_fix, row(9740, '**Bug fix:** maybe').set_locked_test], [null, null], 'a refused line: null, never a guess');
  assert.deepEqual([settingsColumns({}).set_bug_fix, settingsColumns({}).set_locked_test], [null, null], 'no car issue read');
  const cols = new Map(columns('cars').map((/** @type {any} */ c) => [c.name, `${c.type} ${c.mode}`]));
  assert.deepEqual([cols.get('set_bug_fix'), cols.get('set_locked_test')], ['BOOLEAN NULLABLE', 'STRING NULLABLE']);
  assert.ok(['set_bug_fix', 'set_locked_test'].every((c) => LATE_COLUMNS.cars.includes(c)), 'a cars table without them takes the row without them');
});

/** GitHub as the station reads train #9592 and its car: its body now, and as it stood at the go. @param {string} body @param {string} atGo */
function road(body, atGo, trainText) {
  const gh = (/** @type {string[]} */ args) => {
    const q = args.find((a) => a.startsWith('query=')) ?? '';
    const repository = (/** @type {any} */ r) => JSON.stringify({ data: { repository: r } });
    if (/\bi\d+: issue\(/.test(q)) return repository({ i9593: { createdAt: '2026-11-26T08:00:00Z', lastEditedAt: null, body: atGo, userContentEdits: { nodes: [] } } });
    if (q.includes('userContentEdits')) return repository({ issue: { createdAt: '2026-11-26T08:00:00Z', author: { login: 'owner' }, body: trainText, userContentEdits: { pageInfo: { hasNextPage: false, endCursor: '1' }, nodes: [{ id: 'UCE_1', editedAt: '2026-11-26T09:00:00Z', editor: { login: 'owner' }, diff: trainText }] } } });
    if (carsAsked(q)) return carsSaid([{ number: 9593, state: 'OPEN', body }]);
    // #2216: readAll over REST.
    return restTrains({ board: [{ number: 9592, title: 'Autopilot train: #9592', body: trainText, state: 'OPEN', projectItems: { nodes: [] }, subIssues: { nodes: [] } }] })(args) ?? '{}';
  };
  return { gh: onceEach(gh), issue: { body: trainText, roster: planRoster(trainText), cars: [9593], subIssues: [{ number: 9593, title: null, open: true }] } };
}

// protects: G10, the grill's: a go given before the marks invalidated by the marks' own rows, or a marking added after it passing as approved
test('[1739-08ee5f] a go recorded before the marks survives the ingestion with them, and a marking added after it asks for a fresh go', async () => {
  const trainText = ['**Kind:** standard', '**Version:** 0.9.92.', '**State:** draft.', '', "## Before the start: the owner's go", '', '- [x] **Authority** as below.', '- [x] **Lanes: 2**, two at once.', '', '| # | car | depends on | touches |', '|---|---|---|---|', '| 1 | #9593: The car | — | `train/a.mjs` |'].join('\n');
  const dir = tmp('go');
  const file = path.join(dir, STATE_FILE);
  const configFile = path.join(dir, 'go-config.json');
  fs.writeFileSync(configFile, JSON.stringify({ from: '2026-11-26T08:00:00Z', value: JSON.stringify(INHERITED) }));
  /** @type {{ input: string, value: string }[]} */
  const journal = [];
  const latest = async () => [...new Map(journal.map((r) => [r.input, r])).values()];
  const ATGO = '**Developer effort:** xhigh';
  const tick = async (/** @type {string} */ body, /** @type {string} */ at) => {
    const g = road(body, ATGO, trainText);
    const readIt = (/** @type {any} */ kept) => readRoad({ gh: g.gh, board: 'PVT_test', kept, go: { since: null, configFile, nowMs: Date.parse(at), recorded: latest }, token: () => 't', closeOutsImpl: () => new Map(), trainImpl: () => /** @type {any} */ (g.issue), inheritedImpl: () => INHERITED });
    await ingestInputs({ read: readIt, file, write: async (rows) => void journal.push(...rows), latest, now: () => new Date(at) });
    return goVerdict(new Map(journal.map((r) => [r.input, r.value])), { train: 9592 });
  };
  assert.equal((await tick(ATGO, '2026-11-26T09:10:00Z')).ok, true);
  const plan = Object.keys(JSON.parse(String(new Map(journal.map((r) => [r.input, r.value])).get('go_plan:UCE_1'))));
  assert.deepEqual(plan.filter((k) => /bug_fix|locked_test/.test(k)), [], "the grant's plan holds no mark: as one an older station recorded");
  assert.deepEqual(effectiveValues('car', { issue: 9593, body: ATGO, inherited: INHERITED }).bugFix, undefined);
  assert.equal(journal.filter((r) => r.input === 'go_plan:UCE_1').length, 1, 'never rewritten');

  for (const [body, ok, moved] of [
    [`${ATGO}\n**Bug fix:** no`, true, null],
    [`${ATGO}\n**Bug fix:** yes`, false, /effective:9593:bug_fix: \(none\) → yes/],
    [ATGO, true, null],
    [`${ATGO}\n**Locked test:** ${OPT_OUT}`, false, /effective:9593:locked_test: \(none\) → none: a cloud permission only/],
    [`${ATGO}\n**Bug fix:** maybe`, false, /effective:9593:bug_fix: \(none\) → refused/],
  ]) {
    const v = await tick(String(body), '2026-11-26T10:00:00Z');
    assert.equal(v.ok, ok, `${body}: ${v.text}`);
    if (moved) assert.match(v.text, moved);
  }
  assert.equal(journal.filter((r) => r.input === 'go_plan:UCE_1').length, 1, 'the grant never rewritten');
});

/** Gate stand-ins: one train, three cars with these bodies; every run's row goes to runs.jsonl. @param {Record<number, string>} bodies */
function gateStandIns(bodies) {
  const bin = tmp('gate');
  fs.writeFileSync(path.join(bin, 'nproc'), '#!/bin/sh\necho 8\n', { mode: 0o755 });
  const plan = ['**Version:** 0.9.39', '**State:** running', '', '| # | car | depends on | developer effort |', '|---|---|---|---|', ...Object.keys(bodies).map((n, i) => `| ${i + 1} | #${n}: car | — | high (default) |`)].join('\n');
  fs.writeFileSync(path.join(bin, 'settings.json'), JSON.stringify({ bodies: { 9739: plan, ...bodies }, cars: { 9739: Object.keys(bodies).map((n) => ({ number: Number(n), status: 'Todo' })) }, config: null }));
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GATE_') && k !== 'WATCHDOG_NOTIFY_CMD'));
  const env = { ...base, PATH: `${bin}:${process.env.PATH}`, GATE_NO_BOARD: '1', GATE_LEFT_PCT: '50', GATE_WEEKLY_LEFT_PCT: '50', GATE_LOADAVG: '0.5 0.5 0.5', GATE_SETTINGS_STAND_IN: path.join(bin, 'settings.json'), DISPATCH_DEVELOPER_EFFORT: 'high', GATE_RUNS_FILE: path.join(bin, 'runs.jsonl') };
  const gate = (/** @type {number} */ car, extra = {}) => spawnSync('bash', [GATE, '--train', '9739', '--car', String(car)], { env: { ...env, ...extra }, encoding: 'utf8' });
  const rows = () => fs.readFileSync(path.join(bin, 'runs.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return { gate, rows };
}

test('[1739-8cbb3c] the gate journals the Bug fix and Locked test lines with its GO, and with nothing else', () => {
  const s = gateStandIns({ 9740: `**Bug fix:** yes\n**Locked test:** ${OPT_OUT}`, 9741: '## What', 9742: '**Bug fix:** maybe' });
  assert.equal(s.gate(9740).status, 0);
  assert.equal(s.gate(9741).status, 0);
  assert.equal(s.gate(9742).status, 3, 'a refused line stops the car');
  assert.equal(s.gate(9740, { GATE_LEFT_PCT: '5' }).status, 2);
  assert.deepEqual(s.rows().map((r) => [r.car_issue, r.verdict, r.bug_fix, r.locked_test]), [[9740, 'GO', true, OPT_OUT], [9741, 'GO', false, null], [9742, 'STOP', null, null], [9740, 'WAIT', null, null]]);

  const marks = { bug_fix: true, locked_test: OPT_OUT };
  assert.deepEqual([gateRunRow({ verdict: 'WAIT', car: '1' }, { marks }).bug_fix, gateRunRow({ verdict: 'GO' }, { marks }).bug_fix, gateRunRow({ verdict: 'GO', car: '1' }).bug_fix], [null, null, null], 'a WAIT, a --check and an unread car mark nothing');
  const cols = new Map(columns('gate_runs').map((/** @type {any} */ c) => [c.name, `${c.type} ${c.mode}`]));
  assert.deepEqual([cols.get('bug_fix'), cols.get('locked_test')], ['BOOLEAN NULLABLE', 'STRING NULLABLE']);
  const bad = path.join(tmp('marks'), 'marks.json');
  fs.writeFileSync(bad, '{"bug_fix":"yes"}');
  assert.deepEqual([marksOf(bad), marksOf(null), marksOf(path.join(bad, 'none'))], [null, null, null]);
});

// protects: a GO row lost on a journal set up before the marks, or one held for a column the refusal never named
test('[1739-8cbb3c] a gate_runs table without the marks takes the GO row without them, said once', async () => {
  /** @type {Record<string, unknown>[]} */
  const sent = [];
  /** @type {string[]} */
  const warned = [];
  const refuse = async (/** @type {any} */ t) => {
    const row = t.gate_runs[0];
    sent.push(row);
    const missing = ['bug_fix', 'locked_test'].find((c) => c in row);
    return missing ? { ok: false, error: `gate_runs: insert refused: no such field: ${missing}.` } : { ok: true };
  };
  const r = await writeGateRun({ run_id: 'g', verdict: 'GO', bug_fix: true, locked_test: null }, { env: {}, write: refuse, warn: (l) => warned.push(l) });
  assert.equal(r.ok, true);
  assert.deepEqual(sent.map((row) => Object.keys(row)), [['run_id', 'verdict', 'bug_fix', 'locked_test'], ['run_id', 'verdict', 'locked_test'], ['run_id', 'verdict']]);
  assert.deepEqual(warned, ['== gate_runs: written without bug_fix, locked_test (bash rational-trains/quality/setup.sh --tables adds them)']);
});

const atTime = (/** @type {string} */ hhmm) => `2026-11-27T${hhmm}:00.000Z`;
const gateRow = (/** @type {Record<string, unknown>} */ o) => ({ run_id: `g${String(o.recorded_at)}`, source: 'gate', verdict: 'GO', train_issue: 9739, bug_fix: null, locked_test: null, ...o });

test('[1739-a0c163] the arm by the issue number\'s parity: locked, control, none: <why>, late', async () => {
  assert.deepEqual([armOf(9738, { bugFix: true }), armOf(9739, { bugFix: true }), armOf(9738, { bugFix: true, lockedTest: OPT_OUT }), armOf(9738, { bugFix: false }), armOf(9738, { bugFix: true }, null), armOf(9738, { bugFix: true }, { bugFix: false })], ['locked', 'control', OPT_OUT, null, 'late', 'late']);
  assert.equal(armOf(9738, { bugFix: true, lockedTest: OPT_OUT }, { bugFix: true, lockedTest: null }), 'locked', 'a none: added after the GO counts for nothing');
  assert.equal(settingsColumns({ car: 9739, carBody: '**Bug fix:** yes', defaults: DEFAULTS }).set_locked_test, 'control');

  await append('gate_runs', [
    gateRow({ car_issue: 9750, verdict: 'WAIT', recorded_at: atTime('09:00') }),
    gateRow({ car_issue: 9750, bug_fix: false, recorded_at: atTime('09:10') }),
    gateRow({ car_issue: 9750, bug_fix: true, recorded_at: atTime('09:40') }),
    gateRow({ car_issue: 9752, bug_fix: true, locked_test: OPT_OUT, recorded_at: atTime('09:20') }),
    gateRow({ car_issue: 9752, train_issue: 9800, bug_fix: false, recorded_at: atTime('09:00') }),
  ], { token: 'sqlite' });
  const fromJournal = { read: (/** @type {string} */ sql) => query(sql, { token: 'sqlite' }) };
  assert.deepEqual(await goMarks(9750, 9739, fromJournal), { bugFix: false, lockedTest: null }, "the car's first GO, its start");
  assert.deepEqual(await goMarks(9752, 9739, fromJournal), { bugFix: true, lockedTest: OPT_OUT }, 'its own train');
  assert.equal(await goMarks(9754, 9739, fromJournal), null);

  const car = (/** @type {number} */ n, extra = {}) => ({ pr: 1, car_issue: n, train_issue: 9739, set_bug_fix: true, set_locked_test: n % 2 ? 'control' : 'locked', ...extra });
  const goImpl = (/** @type {number} */ n, /** @type {number} */ t) => goMarks(n, t, fromJournal);
  assert.equal((await withGoArm(car(9750), { goImpl, env: {} })).set_locked_test, 'late', 'a fix now, not at its GO');
  assert.equal((await withGoArm(car(9752), { goImpl, env: {} })).set_locked_test, OPT_OUT, 'opted out at its GO');
  assert.equal((await withGoArm(car(9754), { goImpl, env: {} })).set_locked_test, 'late', 'no GO row');
  assert.equal((await withGoArm(car(9754), { goImpl: async () => assert.fail('down'), env: {} })).set_locked_test, null, 'its GO unread: null, never a guess');
  const notFix = car(9756, { set_bug_fix: false, set_locked_test: null });
  assert.equal(await withGoArm(notFix, { goImpl: async () => assert.fail('a car that is not a fix reads no GO'), env: {} }), notFix);
  assert.equal(await withGoArm(car(9750), { goImpl: async () => assert.fail('no read with the journal off'), env: { RT_QUALITY_OFF: '1' } }).then((c) => c.set_locked_test), 'locked', 'the journal off: the row is not written, nothing read');
});

// protects: the fragment's kind and the issue's line read apart, so a fix rides unmarked and dodges the lock
test('[1739-1859ca] the queue holds a fix fragment without **Bug fix:** yes and a feature fragment with it, reading the newest row', async () => {
  const T = 'train/0.9.39';
  const shOf = (/** @type {string} */ kind) => (/** @type {string} */ cmd) => (cmd === 'gh' ? 'rational-trains\n' : `**Change:** ${kind}\n\n- a thing (#9)\n`);
  /** @type {string[]} */
  const log = [];
  const check = (/** @type {string} */ kind, /** @type {() => string | null} */ bugFix, env = {}) => carNoteRefusal({ sh: shOf(kind), target: T, issue: 9, status: [['A', 'changelog.d/9.md']], head: 'abc', copy: false, prefix: '', bugFix, env, log: (l) => log.push(l) });
  assert.match(String(check('fix', () => 'no')), /^#9's note says `\*\*Change:\*\* fix`, and #9 has no `\*\*Bug fix:\*\* yes` line, .*add the line to #9's head lines, let a tick ingest it, then run the queue again; nothing was released$/);
  assert.equal(check('fix', () => 'yes'), null);
  assert.match(String(check('feature', () => 'yes')), /^#9 says `\*\*Bug fix:\*\* yes`, and its note says `\*\*Change:\*\* feature`, which no defect's repair is/);
  assert.equal(check('feature', () => 'no'), null);
  for (const said of ['yes', 'no']) assert.equal(check('breaking', () => said), null, `breaking with ${said}`);
  assert.match(String(check('fix', () => 'refused')), /^#9's \*\*Bug fix:\*\* line is refused/);
  assert.match(String(check('fix', () => assert.fail('Access Denied'))), /could not be read from the journal \(Access Denied\): run the queue again; nothing was released$/);
  assert.equal(check('fix', () => null), null, 'a station older than the marks writes no row');
  assert.equal(check('fix', () => assert.fail('no read with the journal off'), { RT_QUALITY_OFF: '1' }), null);
  assert.deepEqual(log, ["== the Bug fix line: no station has read #9's yet (one older than #1739 writes none): not checked", '== the Bug fix line: not checked, the journal is off here (RT_QUALITY_OFF=1)']);
  assert.equal(markRefusal({ issue: 9, kind: null, bugFix: () => assert.fail('no kind, no read') }), null);

  const input = (/** @type {number} */ train, /** @type {string} */ value, /** @type {string} */ hhmm) => ({ event_id: `${train}:${value}:${hhmm}`, train_issue: train, input: 'car:9760:bug_fix', value, said_at: atTime(hhmm) });
  await append('train_inputs', [input(9739, 'no', '09:00'), input(9739, 'yes', '09:30'), input(9800, 'none', '09:45'), { ...input(9739, 'yes', '09:50'), input: 'car:9761:bug_fix' }], { token: 'sqlite' });
  const rows = await query(bugFixSql(9760), { token: 'sqlite' });
  assert.equal(newestBugFix(9760, { read: () => rows }), 'yes', 'the line added at the hold, its train gone from another');
  assert.equal(newestBugFix(9760), 'yes', 'through the journal itself');
  assert.equal(newestBugFix(9762), null);
});

// protects: the hold reaching the queue's start into a train branch, before anything is merged or pushed
test('[1739-1859ca] the release queue stops a fix car whose newest row says no line at its start, nothing merged', async () => {
  const head = 'b'.repeat(40);
  /** @type {string[]} */
  const calls = [];
  const sh = (/** @type {string} */ cmd, /** @type {string[]} */ args) => {
    calls.push(`${cmd} ${args.join(' ')}`);
    if (args.includes('MERGE_HEAD')) throw new Error('no merge');
    if (cmd === 'gh') return args[0] === 'pr' ? JSON.stringify({ headRefOid: head, headRefName: 'fix/9763-a-defect', title: 'fix: a defect (#9763)' }) : 'rational-trains\n';
    if (args[0] === 'rev-parse' && args[1] === 'HEAD') return head;
    if (args[0] === 'merge-base') return 'c'.repeat(40);
    if (args[0] === 'diff') return 'A\tchangelog.d/9763.md\n';
    if (args[0] === 'show' && args[1] === `${head}:changelog.d/9763.md`) return '**Change:** fix\n\n- a defect mended (#9763)\n';
    if (args[0] === 'show') throw new Error('no such file');
    return '';
  };
  await append('train_inputs', [{ event_id: 'q9763', train_issue: 9739, input: 'car:9763:bug_fix', value: 'no', said_at: atTime('10:00') }], { token: 'sqlite' });
  const was = process.env.RT_QUALITY_OFF;
  process.env.RT_QUALITY_OFF = '0';
  try {
    await assert.rejects(releaseCar({ pr: 9763, target: 'train/0.9.39', train: 9739, dryRun: true, sh, log: () => {} }), (error) => {
      assert.equal(/** @type {any} */ (error).step, 'start');
      assert.match(String(/** @type {Error} */ (error).message), /#9763 has no `\*\*Bug fix:\*\* yes` line/);
      return true;
    });
  } finally {
    process.env.RT_QUALITY_OFF = was;
  }
  assert.deepEqual(calls.filter((c) => /^git (?:merge|push|commit) /.test(c)), [], 'nothing merged, committed or pushed');
});
