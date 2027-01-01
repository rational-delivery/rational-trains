// Imported first: the made-up names, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { commentBody, FIELDS, headOf, readWeeklyWindow, runGate, signal, tick, trainOf, WEEKLY_IGNORED, weeklyWindowLine, weeklyWindowNote, weeklyWindowOf, withState } from '../../train/signal.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { restTrains } from '../../ci/test/fixtures/rest-trains.mjs';
import { carsAsked, carsSaid } from '../../ci/test/fixtures/issue-gh.mjs';

const root = productRoot();
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const GATE = path.join(systemRoot(), 'train/gate.sh');
const SIGNAL = path.join(systemRoot(), 'train/signal.mjs');

const LINE_699 = '**Weekly window:** ignored (the owner, 2026-10-10: a business decision for this train). The **5-hour window keeps its 10% reserve**: under it, the train pauses and resumes after the reset.';
const GO = ["## Before the start: the owner's go", '', '- [x] **Authority** as below.', '- [x] **Lanes: 2**'].join('\n');
const body = (n, { state = 'ready', version, kind = '', weekly = null }) => [kind && `**Kind:** ${kind}`, weekly, `**Short name:** T${n}`, `**Version:** ${version}`, `**State:** ${state}`, '**Manual:** none', '', GO].filter(Boolean).join('\n');

test('the Weekly window line: `ignored` and nothing else', () => {
  assert.deepEqual(weeklyWindowOf(LINE_699), { ignored: true, word: 'ignored', line: LINE_699.slice('**Weekly window:** '.length) });
  assert.ok(weeklyWindowOf(body(699, { version: '0.5.5', weekly: LINE_699 })).ignored, 'among the other head lines');
  assert.ok(weeklyWindowOf('**Weekly window**: Ignored.').ignored, 'the colon outside the bold, any case, a full stop');
  assert.ok(weeklyWindowOf('**Weekly window:** ignored <!-- Owner, 10-10 -->\r\n**State:** ready\r\n').ignored, 'a note on the line, CRLF');

  assert.deepEqual(weeklyWindowOf(body(698, { version: '0.5.4' })), { ignored: false, word: null, line: null }, 'no line');
  assert.deepEqual(weeklyWindowOf(''), { ignored: false, word: null, line: null });
  assert.deepEqual(weeklyWindowOf(undefined), { ignored: false, word: null, line: null });
  for (const [written, word] of [['ignore', 'ignore'], ['not ignored', 'not'], ['ignored-for-now', 'ignored-for-now'], ['default', 'default'], ['ignoreD2', 'ignored2'], ['`ignored`', null], ['"ignored"', null], ['<ignored, or no line>', null], ['', null], ['0%', null]]) {
    const w = weeklyWindowOf(`**Weekly window:** ${written}`);
    assert.deepEqual([w.ignored, w.word, w.line], [false, word, written], written);
  }

  for (const quoted of ['<!--\n**Weekly window:** ignored\n-->', '<!-- **Weekly window:** ignored -->', '> **Weekly window:** ignored', '- **Weekly window:** ignored', 'Owner set **Weekly window:** ignored for it.', '| **Weekly window:** ignored |', '`**Weekly window:** ignored`', 'Weekly window: ignored']) assert.equal(weeklyWindowOf(quoted).line, null, quoted);
  for (const fence of ['```', '~~~', '````markdown']) {
    const close = fence.replace(/[a-z]+$/, '');
    assert.equal(weeklyWindowOf(`${fence}\n**Weekly window:** ignored\n${close}\n**State:** ready`).line, null, `${fence}: a fenced example`);
    assert.ok(weeklyWindowOf(`${fence}\n**Kind:** cart\n${close}\n**Weekly window:** ignored`).ignored, `${fence}: after the fence`);
  }
  assert.equal(weeklyWindowOf('```\n~~~\n**Weekly window:** ignored\n~~~').line, null, 'another fence mark does not close the first');
  assert.equal(weeklyWindowOf('```\nan unclosed fence\n\n**Weekly window:** ignored').line, null, 'an unclosed fence hides the rest: the reserve holds');
  assert.equal(weeklyWindowOf('    **Weekly window:** ignored').line, null, 'indented as code');
  assert.equal(weeklyWindowOf('\t**Weekly window:** ignored').line, null, 'a tab');
  assert.ok(weeklyWindowOf('  **Weekly window:** ignored').ignored, 'two spaces are no code block');
  assert.ok(!weeklyWindowOf('**Weekly window:** default\n**Weekly window:** ignored').ignored);

  assert.equal(weeklyWindowNote(LINE_699), null);
  assert.equal(weeklyWindowNote(body(698, { version: '0.5.4' })), null);
  assert.equal(weeklyWindowNote('**Weekly window:** ignore'), '**Weekly window:** "ignore" is not "ignored", the one word that line takes: the weekly reserve holds for it');
  assert.equal(weeklyWindowNote('**Weekly window:** `ignored`'), 'its **Weekly window:** line starts with no word ("ignored", written bare, is the one it takes): the weekly reserve holds for it');
  assert.deepEqual(['**Weekly window:** ignored', '', '**Weekly window:** Ignore', '**Weekly window:** `ignored`'].map((b) => weeklyWindowLine(weeklyWindowOf(b))), ['ignored', 'default', 'other ignore', 'other (no word)']);
  assert.equal(WEEKLY_IGNORED, 'ignored');
});

test('a state change keeps the line, and the other head lines read as before', () => {
  const b = body(699, { version: '0.5.5', weekly: LINE_699 });
  const moved = withState(b, 'running');
  assert.equal(moved, b.replace('**State:** ready', '**State:** running'));
  assert.ok(weeklyWindowOf(moved).ignored);
  assert.deepEqual(headOf(b), headOf(body(699, { version: '0.5.5' })));
  assert.deepEqual(headOf(b), { state: 'ready', stateWord: 'ready', kind: 'standard', kindWord: null, version: '0.5.5' });
});

const restSaid = (number, text) => JSON.stringify({ number, state: 'open', body: text, html_url: `https://github.com/${REPO}/issues/${number}` });

function standIns(bodies = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weekly-738-'));
  const bin = path.join(dir, 'bin');
  const trains = path.join(dir, 'trains');
  fs.mkdirSync(bin);
  fs.mkdirSync(trains);
  for (const [name, script] of [['pgrep', 'exit 1'], ['sleep', 'exit 0']]) fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'gh'), ['#!/bin/sh', `echo "$*" >> "${path.join(dir, 'gh.log')}"`, `f="${dir}/\${2##*/}.json"`, 'if [ -f "$f" ]; then cat "$f"; else echo "gh: Not Found (HTTP 404)" >&2; exit 1; fi', ''].join('\n'), { mode: 0o755 });
  for (const [n, text] of Object.entries(bodies)) {
    fs.writeFileSync(path.join(trains, `${n}.md`), text);
    fs.writeFileSync(path.join(dir, `${n}.json`), restSaid(Number(n), text));
  }
  const ghLog = () => (fs.existsSync(path.join(dir, 'gh.log')) ? fs.readFileSync(path.join(dir, 'gh.log'), 'utf8').trim().split('\n') : []);
  return { dir, bin, trains, ghLog, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

// The gate's variables a developer's shell may carry: a test sets its own.
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GATE_')));
const BODIES = {
  699: body(699, { version: '0.5.5', weekly: LINE_699 }),
  698: body(698, { version: '0.5.4', state: 'running' }),
  700: body(700, { version: '0.5.6', weekly: '**Weekly window:** ignore' }),
  701: body(701, { version: '0.5.7', weekly: '**Weekly window:** `ignored`' }),
  702: body(702, { version: '0.5.8', weekly: '```\n**Weekly window:** ignored\n```' }),
};
const IGNORED_699 = "weekly window: ignored for train #699 (its issue says so: the owner's business decision)";
const lastLine = (r) => r.stdout.trim().split('\n').at(-1);

test('the gate: with the line, the weekly window at 3% is GO; the 5-hour reserve still holds', () => {
  const s = standIns(BODIES);
  try {
    const gate = (args, env = {}) => spawnSync('bash', [GATE, ...args], { env: { ...cleanEnv(), PATH: `${s.bin}:${process.env.PATH}`, GATE_NO_BOARD: '1', GATE_LOADAVG: '0.10 0.10 0.10', GATE_TRAIN_BODY_DIR: s.trains, ...env }, encoding: 'utf8' });
    const go = gate(['--train', '699', '--car', '631'], { GATE_LEFT_PCT: '50', GATE_WEEKLY_LEFT_PCT: '3' });
    assert.equal(go.status, 0, go.stdout);
    assert.deepEqual(go.stdout.trim().split('\n').slice(-3), ['weekly window left: 3% (resets test)', IGNORED_699, 'GATE: GO']);

    const fiveHour = gate(['--train', '699', '--car', '631'], { GATE_LEFT_PCT: '5', GATE_WEEKLY_LEFT_PCT: '3' });
    assert.equal(fiveHour.status, 2);
    assert.deepEqual(fiveHour.stdout.trim().split('\n').slice(-2), [IGNORED_699, 'GATE: WAIT (<10% of the 5-hour window left)']);

    const lanes = gate(['--train', '699', '--car', '631', '--lanes-running', '1'], { GATE_LEFT_PCT: '14', GATE_WEEKLY_LEFT_PCT: '3' });
    assert.equal(lanes.status, 2, 'the lane reserve is untouched');
    assert.equal(lastLine(lanes), 'GATE: WAIT (<15% of the 5-hour window left, with 1 lane(s) running)');
    assert.equal(gate(['--train', '699', '--car', '631', '--lanes-running', '1'], { GATE_LEFT_PCT: '15', GATE_WEEKLY_LEFT_PCT: '3' }).status, 0);

    assert.equal(gate(['--train', '699', '--car', '631'], { GATE_LEFT_PCT: '?', GATE_WEEKLY_LEFT_PCT: '3' }).status, 2, 'an unreadable 5-hour window still WAITs');
    for (const weekly of ['0', '-4', 'x', '?']) assert.equal(gate(['--train', '699', '--car', '631'], { GATE_LEFT_PCT: '50', GATE_WEEKLY_LEFT_PCT: weekly }).status, 0, `weekly ${weekly}`);
    const explicit = gate(['--train', '699', '--car', '631'], { GATE_LEFT_PCT: '50', GATE_WEEKLY_LEFT_PCT: '3', GATE_WEEKLY_RESERVE_PCT: '20' });
    assert.deepEqual([explicit.status, explicit.stdout.includes(IGNORED_699)], [0, true]);
    assert.deepEqual(s.ghLog(), [], 'with the stand-ins, GitHub is never asked');
  } finally {
    s.done();
  }
});

test('the gate: without the line, a wrong word or an unreadable issue, the weekly reserve holds', () => {
  const s = standIns(BODIES);
  try {
    const gate = (train, env = {}) => spawnSync('bash', [GATE, '--train', String(train), '--car', '1'], { env: { ...cleanEnv(), PATH: `${s.bin}:${process.env.PATH}`, GATE_NO_BOARD: '1', GATE_LOADAVG: '0.10 0.10 0.10', GATE_TRAIN_BODY_DIR: s.trains, GATE_LEFT_PCT: '50', GATE_WEEKLY_LEFT_PCT: '3', ...env }, encoding: 'utf8' });
    const WAIT = 'GATE: WAIT (<10% of the weekly window left, resets test)';
    const said = (r) => r.stdout.trim().split('\n').filter((l) => l.startsWith('weekly window: '));

    const without = gate(698);
    assert.equal(without.status, 2);
    assert.deepEqual(without.stdout.trim().split('\n').slice(-2), ['weekly window left: 3% (resets test)', WAIT], 'no line: the output as it was');
    assert.deepEqual(said(without), []);

    for (const [train, note] of [
      [700, 'weekly window: train #700\'s line says "ignore", not "ignored": the weekly reserve holds'],
      [701, 'weekly window: train #701\'s line starts with no word ("ignored", written bare, is the one it takes): the weekly reserve holds'],
      [703, "weekly window: train #703's issue could not be read, so its Weekly window line was not looked for: the weekly reserve holds"],
    ]) {
      const held = gate(train);
      assert.deepEqual([held.status, lastLine(held), said(held)], [2, WAIT, [note]], `#${train}`);
      const go = gate(train, { GATE_WEEKLY_LEFT_PCT: '40' });
      assert.deepEqual([go.status, lastLine(go), said(go)], [0, 'GATE: GO', [note]], `#${train}, 40% left`);
    }
    const fenced = gate(702);
    assert.deepEqual([fenced.status, lastLine(fenced), said(fenced)], [2, WAIT, []], 'a quoted example is no line at all');

    assert.equal(lastLine(gate(698, { GATE_WEEKLY_LEFT_PCT: '19', GATE_WEEKLY_RESERVE_PCT: '20' })), 'GATE: WAIT (<20% of the weekly window left, resets test)');
    const off = gate(698, { GATE_WEEKLY_RESERVE_PCT: '0' });
    assert.equal(off.status, 0);
    assert.doesNotMatch(off.stdout, /weekly/, '0 in the environment: off as before, with nothing read and nothing said');
    assert.deepEqual(s.ghLog(), []);
  } finally {
    s.done();
  }
});

test('the gate: --check and the older stand-in runs read no issue', () => {
  const s = standIns(BODIES);
  try {
    const gate = (args, env = {}) => spawnSync('bash', [GATE, ...args], { env: { ...cleanEnv(), PATH: `${s.bin}:${process.env.PATH}`, GATE_NO_BOARD: '1', GATE_LOADAVG: '0.10 0.10 0.10', GATE_LEFT_PCT: '50', GATE_WEEKLY_LEFT_PCT: '3', ...env }, encoding: 'utf8' });
    const WAIT = 'GATE: WAIT (<10% of the weekly window left, resets test)';
    for (const args of [['--check'], ['--check', '--train', '699'], ['--check', '--train', '699', '--car', '631']]) {
      const checked = gate(args, { GATE_TRAIN_BODY_DIR: s.trains });
      assert.deepEqual([checked.status, lastLine(checked)], [2, WAIT], args.join(' '));
      assert.doesNotMatch(checked.stdout, /ignored/);
    }
    const older = gate(['--train', '699', '--car', '631']);
    assert.deepEqual([older.status, lastLine(older)], [2, WAIT], 'the usage stand-in alone: no body, the default reserve');
    assert.doesNotMatch(older.stdout, /weekly window: /);
    assert.equal(gate(['--check'], { GATE_WEEKLY_RESERVE_PCT: '0' }).status, 0);
    assert.equal(lastLine(gate(['--check'], { GATE_WEEKLY_RESERVE_PCT: '0', GATE_LEFT_PCT: '5' })), 'GATE: WAIT (<10% of the 5-hour window left)');
    assert.deepEqual(s.ghLog(), [], 'gh was never run');
  } finally {
    s.done();
  }
});

test('the gate, as a conductor runs it: it asks GitHub for its own train only', () => {
  const s = standIns({ 699: BODIES[699], 698: BODIES[698] });
  try {
    // The body directory would say the opposite for both trains: outside tests it is not looked at.
    const lies = path.join(s.dir, 'lies');
    fs.mkdirSync(lies);
    fs.writeFileSync(path.join(lies, '698.md'), BODIES[699]);
    fs.writeFileSync(path.join(lies, '699.md'), BODIES[698]);
    const gate = (train) => spawnSync('bash', [GATE, '--train', String(train), '--car', '1'], { env: { ...cleanEnv(), PATH: `${s.bin}:${process.env.PATH}`, HOME: s.dir, GATE_NO_BOARD: '1', GATE_LOADAVG: '0.10 0.10 0.10', GATE_TRAIN_BODY_DIR: lies }, encoding: 'utf8' });
    const said = (r) => r.stdout.trim().split('\n').filter((l) => l.startsWith('weekly window: '));

    const own = gate(699);
    assert.deepEqual(said(own), [IGNORED_699]);
    assert.equal(own.status, 2, 'the line is no GO: the 5-hour window could not be read');
    assert.match(lastLine(own), /^GATE: WAIT \(usage unreadable/);
    assert.deepEqual(said(gate(698)), [], 'a train without the line: nothing said');
    assert.deepEqual(said(gate(703)), ["weekly window: train #703's issue could not be read, so its Weekly window line was not looked for: the weekly reserve holds"]);
    assert.deepEqual(s.ghLog(), [699, 698, 703].map((n) => `api repos/${REPO}/issues/${n}`), 'one read per run, of the train named');
  } finally {
    s.done();
  }
});

test('signal.mjs --weekly-window: one word for the gate, and never a wait', () => {
  const s = standIns(BODIES);
  try {
    // 20 s is the test's own limit, not a measure: ghText's first wait on a rate limit is 30 s.
    const run = (args, env = {}) => spawnSync(process.execPath, [SIGNAL, ...args], { env: { ...cleanEnv(), PATH: `${s.bin}:${process.env.PATH}`, ...env }, encoding: 'utf8', timeout: 20_000 });
    assert.deepEqual([699, 698, 700, 701, 702].map((n) => run(['--weekly-window', String(n)]).stdout), ['ignored\n', 'default\n', 'other ignore\n', 'other (no word)\n', 'default\n']);
    const missing = run(['--weekly-window', '703']);
    assert.equal(missing.status, 1);
    assert.match(missing.stdout, /^unreadable: /);
    fs.writeFileSync(path.join(s.bin, 'gh'), '#!/bin/sh\necho "gh: API rate limit exceeded (HTTP 403)" >&2\nexit 1\n', { mode: 0o755 });
    const limited = run(['--weekly-window', '699']);
    assert.deepEqual([limited.status, limited.signal], [1, null], 'a rate limit is unreadable now, not a wait');
    assert.match(limited.stdout, /^unreadable: /);

    assert.equal(run(['--weekly-window', '699', '--body-file', path.join(s.trains, '698.md')]).stdout, 'default\n', 'the gate tests\' stand-in: the file, not GitHub');
    for (const bad of [['--weekly-window', 'x'], ['--weekly-window', '699', '700'], ['--weekly-window', '699', '--post'], ['--weekly-window', '699', '--set-state', '699'], ['--weekly-window', '699', '--ensure-field'], ['--body-file', path.join(s.trains, '699.md')]]) {
      const r = run(bad);
      assert.deepEqual([r.status, r.stdout], [64, ''], bad.join(' '));
    }
  } finally {
    s.done();
  }

  const asked = [];
  const w = readWeeklyWindow(699, { gh: (args) => (asked.push(args), restSaid(699, BODIES[699])) });
  assert.ok(w.ignored);
  assert.deepEqual(asked, [['api', `repos/${REPO}/issues/699`]]);
  assert.throws(() => readWeeklyWindow(699, { gh: () => { throw new Error('HTTP 502'); } }), /HTTP 502/);
});

const board = (values) => Object.entries(values).map(([key, value]) => (key === 'Version' ? { text: value, field: { id: FIELDS[key], name: key } } : { name: value, field: { id: FIELDS[key], name: key } }));
const issue = (number, text, { fields = {}, cars = [1] } = {}) => ({ number, title: `Autopilot train: T${number}`, state: 'OPEN', body: text, projectItems: { nodes: [{ id: `item-${number}`, project: { number: 2 }, fieldValues: { nodes: board(fields) } }] }, subIssues: { nodes: cars.map((n) => ({ number: n, state: 'OPEN' })) } });
const ARRIVED = issue(707, body(707, { state: 'arrived', version: '0.5.2' }), { fields: { 'Train state': 'arrived', Status: 'Done', Version: '0.5.2' } });
const standard = (weekly = null) => issue(699, body(699, { version: '0.5.5', weekly }), { fields: { 'Train state': 'ready', Version: '0.5.5' }, cars: [631] });
const ambulance = (weekly = null) => issue(761, body(761, { version: '0.5.9', kind: 'ambulance (🚑💉)', weekly }), { fields: { 'Train state': 'ready', Version: '0.5.9' }, cars: [801] });
const WEEKLY_WAIT = 'WAIT (<10% of the weekly window left, resets 2026-10-14T07:00:00Z)';
const weekAt3 = (calls) => (o) => (calls.push(o), o?.weeklyIgnored ? { go: true, text: 'GO' } : { go: false, text: WEEKLY_WAIT });
const six = (conditions) => conditions.find((c) => c.id === '6');

test('the signal: only the train that carries the line is asked without the weekly window', () => {
  const run = (trains, over = {}) => {
    const calls = [];
    const r = signal({ trains: [ARRIVED, ...trains].map(trainOf), gate: weekAt3(calls), ...over });
    return { r, calls };
  };

  const a = run([standard(LINE_699), ambulance()], { blockers: [{ number: 730 }] });
  assert.deepEqual(a.calls, [{ weeklyIgnored: true }, { weeklyIgnored: false }]);
  assert.equal(a.r.outcome, 'red', "the Ambulance does not start on #699's answer");
  assert.ok(six(a.r.conditions).ok);
  assert.deepEqual([a.r.also.train, six(a.r.also.conditions).ok, six(a.r.also.conditions).text], [761, false, `the gate says ${WEEKLY_WAIT}`]);
  assert.match(a.r.line, /^#699 🔴 red: 3\. open `blocks-trains`: #730; the Ambulance #761 \(T761 0\.5\.9\) is red too: 6\. the gate says WAIT \(<10% of the weekly window left/);

  const b = run([standard(), ambulance(LINE_699)]);
  assert.deepEqual(b.calls, [{ weeklyIgnored: false }, { weeklyIgnored: true }]);
  assert.deepEqual([b.r.outcome, b.r.train, b.r.passed], ['ambulance', 761, 699]);
  assert.match(b.r.passedReasons, /^6\. the gate says WAIT \(<10% of the weekly window left/);
  assert.match(six(b.r.conditions).text, /^the gate says GO \(the 5-hour window; the weekly window is ignored for #761 /);

  assert.deepEqual(run([standard(), ambulance()], { blockers: [{ number: 730 }] }).calls, [{ weeklyIgnored: false }]);
  assert.deepEqual(run([standard(LINE_699), ambulance(LINE_699)], { blockers: [{ number: 730 }] }).calls, [{ weeklyIgnored: true }]);
  const asked = [];
  const broken = signal({ trains: [ARRIVED, standard(), ambulance()].map(trainOf), gate: (o) => { asked.push(o); throw new Error('bash: not found'); } });
  assert.deepEqual([broken.outcome, asked.length, six(broken.conditions).text], ['red', 1, 'the gate says unreadable (bash: not found)']);
});

test('the signal: green for the train with the line, and it says why', () => {
  const run = (train, gate) => {
    const calls = [];
    const trains = [ARRIVED, train].map(trainOf);
    return { r: signal({ trains, gate: gate ?? weekAt3(calls) }), calls, trains };
  };
  const green = run(standard(LINE_699));
  assert.deepEqual(green.calls, [{ weeklyIgnored: true }]);
  assert.equal(green.r.line, "#699 🟢 green: T699 0.5.5 may start (the owner's go and all six conditions hold)");
  assert.equal(six(green.r.conditions).text, "the gate says GO (the 5-hour window; the weekly window is ignored for #699 (T699 0.5.5): its issue says so, the owner's business decision (#738))");
  assert.deepEqual(green.r.notes, ['#699 (T699 0.5.5): its issue says **Weekly window:** ignored, so the gate was asked without the weekly window for it, and for it alone; the 5-hour window holds']);
  assert.match(commentBody(green.r, { trains: green.trains, now: new Date('2026-10-10T08:00:00Z') }), /- ✅ \*\*6\.\*\* the gate says GO \(the 5-hour window; the weekly window is ignored for #699 /);

  const held = run(standard());
  assert.deepEqual(held.calls, [{ weeklyIgnored: false }]);
  assert.equal(held.r.line, `#699 🔴 red: 6. the gate says ${WEEKLY_WAIT}`);
  assert.deepEqual(held.r.notes, []);

  const fiveHour = run(standard(LINE_699), () => ({ go: false, text: 'WAIT (<10% of the 5-hour window left)' }));
  assert.equal(fiveHour.r.outcome, 'red', 'the 5-hour window holds with the line');
  assert.match(fiveHour.r.line, /^#699 🔴 red: 6\. the gate says WAIT \(<10% of the 5-hour window left\) \(the weekly window is ignored for #699 /);

  for (const [written, note] of [['ignore', '**Weekly window:** "ignore" is not "ignored", the one word that line takes'], ['`ignored`', 'its **Weekly window:** line starts with no word ("ignored", written bare, is the one it takes)']]) {
    const typo = run(standard(`**Weekly window:** ${written}`));
    assert.deepEqual(typo.calls, [{ weeklyIgnored: false }], written);
    assert.equal(typo.r.outcome, 'red');
    assert.deepEqual(typo.r.notes, [`#699 (T699 0.5.5): ${note}: the weekly reserve holds for it`]);
  }
  const past = issue(707, body(707, { state: 'arrived', version: '0.5.2', weekly: '**Weekly window:** ignore' }), { fields: { 'Train state': 'arrived', Status: 'Done', Version: '0.5.2' } });
  assert.deepEqual(signal({ trains: [past, standard()].map(trainOf), gate: weekAt3([]) }).notes, []);
  const draft = issue(700, body(700, { state: 'draft', version: '0.5.6', weekly: '**Weekly window:** ignore' }), { fields: { 'Train state': 'draft' } });
  const idle = signal({ trains: [ARRIVED, draft].map(trainOf) });
  assert.deepEqual([idle.outcome, idle.notes.length], ['idle', 1]);
  assert.match(idle.notes[0], /^#700 \(T700 0\.5\.6\): \*\*Weekly window:\*\* "ignore" is not "ignored"/);
});

test('runGate: the weekly check off for one call, through the environment', () => {
  const seen = [];
  const spawn = (cmd, args, opts) => (seen.push([cmd, args.slice(1), opts.env.GATE_WEEKLY_RESERVE_PCT, opts.env.KEPT]), { status: 0, stdout: 'GATE: GO\n' });
  const env = { KEPT: 'yes', GATE_WEEKLY_RESERVE_PCT: '20' };
  runGate({ spawn, env, weeklyIgnored: true });
  runGate({ spawn, env });
  runGate({ spawn, env: { KEPT: 'yes' } });
  assert.deepEqual(seen, [['bash', ['--check'], '0', 'yes'], ['bash', ['--check'], '20', 'yes'], ['bash', ['--check'], undefined, 'yes']]);
  assert.deepEqual(env, { KEPT: 'yes', GATE_WEEKLY_RESERVE_PCT: '20' }, "the caller's environment is not changed");

  const real = (weeklyIgnored, left) => runGate({ weeklyIgnored, env: { ...cleanEnv(), GATE_LEFT_PCT: left, GATE_WEEKLY_LEFT_PCT: '3' } });
  assert.deepEqual([real(true, '50').go, real(false, '50').text], [true, 'WAIT (<10% of the weekly window left, resets test)']);
  assert.deepEqual([real(true, '5').text, real(false, '5').text], ['WAIT (<10% of the 5-hour window left)', 'WAIT (<10% of the 5-hour window left)']);
});

test('a tick, to the real gate: the line on the issue decides', () => {
  const gh = (issues) => (args) => {
    const q = (args.find((x) => x.startsWith('query=')) ?? '').slice(6);
    // #2216: readAll over REST.
    const rest = restTrains({ board: issues })(args);
    if (rest != null) return rest;
    if (carsAsked(q)) return carsSaid([]);
    throw new Error(`unexpected gh ${args.join(' ').slice(0, 120)}`);
  };
  const before = { ...process.env };
  const at = (left, weekly, train) => {
    for (const k of Object.keys(process.env)) if (k.startsWith('GATE_')) delete process.env[k];
    Object.assign(process.env, { GATE_LEFT_PCT: left, GATE_WEEKLY_LEFT_PCT: weekly });
    return tick({ gh: gh([ARRIVED, train]) });
  };
  try {
    const green = at('50', '3', standard(LINE_699));
    assert.equal(green.line, "#699 🟢 green: T699 0.5.5 may start (the owner's go and all six conditions hold)");
    assert.ok(green.warnings.some((w) => /asked without the weekly window/.test(w)));
    assert.equal(at('50', '3', standard()).line, '#699 🔴 red: 6. the gate says WAIT (<10% of the weekly window left, resets test)');
    assert.match(at('5', '3', standard(LINE_699)).line, /^#699 🔴 red: 6\. the gate says WAIT \(<10% of the 5-hour window left\)/);
    assert.equal(at('50', '40', standard()).outcome, 'green', 'room in both windows: green without the line');
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in before)) delete process.env[k];
    Object.assign(process.env, before);
  }
});

test('the template offers the line in a comment, and the docs say what it does', () => {
  const template = read('.github/ISSUE_TEMPLATE/autopilot-train.md');
  for (const file of ['.github/ISSUE_TEMPLATE/autopilot-train.md', '.github/ISSUE_TEMPLATE/ambulance-train.md']) {
    assert.deepEqual(weeklyWindowOf(read(file)), { ignored: false, word: null, line: null }, `${file}: as pasted, the default reserve`);
    const bullet = read(file).split('\n').find((l) => l.startsWith('- **The weekly usage window**'));
    assert.match(bullet, /`\*\*Weekly window:\*\* ignored`.*the owner's business decision/, `${file}: the gate's weekly bullet`);
  }
  const lines = template.split('\n');
  const at = (re) => lines.findIndex((l) => re.test(l));
  const open = at(/^<!-- Optional \(#738\)/);
  const close = lines.findIndex((l, i) => i >= open && l.includes('-->'));
  assert.ok(open > at(/^\*\*Kind:\*\*/) && close < at(/^\*\*Short name:\*\*/), 'the comment stands between Kind and Short name');
  const note = lines.slice(open, close + 1).join('\n');
  assert.match(note, /^\*\*Weekly window:\*\* ignored$/m, 'the line as it is written, ready to copy');
  assert.match(note, /Only the owner/);
  assert.match(note, /never adds, changes or removes it/);
  assert.match(note, /5-hour/);

  const dispatcher = read('docs/designs/train-dispatcher.md');
  for (const word of ['`**Weekly window:** ignored`', 'signal.mjs --weekly-window <train>', 'GATE_TRAIN_BODY_DIR', 'weekly-window-738.test.mjs', "weekly window: ignored for train #699 (its issue says so: the owner's business decision)"]) assert.ok(dispatcher.includes(word), `train-dispatcher.md: ${word}`);
  assert.match(read('docs/designs/train-lanes.md'), /`\*\*Weekly window:\*\* ignored`/);
  assert.match(read(`${systemPrefix()}train/gate.sh`), /node "\$here\/train\/signal\.mjs" --weekly-window "\$train"/);
  // Not the car's changelog.d fragment: the train's release consumes it.
});
