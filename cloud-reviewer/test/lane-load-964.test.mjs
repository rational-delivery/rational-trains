import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadInstructions } from '../../lib/instructions.mjs';

import { CONFIG_PIN, ENV, LANE_FLOOR, budgetLine, laneWorkers, testWorkers, workersOf } from '../../train/lane-budget.mjs';
import { MAX_OVER_STEP_MS, beat, heartbeatFile, loadSince, loadText } from '../../train/heartbeat.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { inApp } from '../../lib/product.mjs';
import { notHeld } from '../../ci/test/fixtures/product.mjs';
import { OLD_SWITCH_PREFIX } from '../../lib/env-names.mjs';
import { restCarsSaid } from '../../ci/test/fixtures/issue-gh.mjs';

const root = productRoot();
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const GATE = path.join(systemRoot(), 'train/gate.sh');
const BUDGET = path.join(systemRoot(), 'train/lane-budget.mjs');
const MIN = 60_000;

test('the budget: cores ÷ lanes, floor 2, never above the config', () => {
  assert.equal(CONFIG_PIN, '50%');
  assert.equal(LANE_FLOOR, 2);
  // The box of the accident: 8 cores.
  assert.deepEqual([1, 2, 3, 4, 5].map((lanes) => laneWorkers({ cores: 8, lanes })), [4, 4, 2, 2, 2]);
  assert.equal(laneWorkers({ cores: 8, lanes: 0 }), 4, 'no lanes is a single run');
  assert.equal(laneWorkers({ cores: 16, lanes: 3 }), 5);
  assert.equal(laneWorkers({ cores: 32, lanes: 2 }), 16, 'cores ÷ 2 is the pin itself');
  assert.equal(laneWorkers({ cores: 4, lanes: 3 }), 2, 'the floor');
  assert.equal(laneWorkers({ cores: 2, lanes: 3 }), 1, 'the config wins over the floor: 50% of 2 cores is 1');
  // Done when: lanes running together ask for no more workers than the machine has cores (from 6 cores
  // up; below that the floor of 2 is the deliberate exception, a serial run per car being worse).
  for (let cores = 6; cores <= 64; cores++) for (const lanes of [1, 2, 3]) assert.ok(lanes * laneWorkers({ cores, lanes }) <= cores, `${lanes} lanes on ${cores} cores`);
  // The pin as vitest 4 resolves a percentage: rounded, between 1 and the cores.
  assert.deepEqual([1, 2, 3, 7, 8].map((c) => workersOf('50%', c)), [1, 1, 2, 4, 4]);
  assert.equal(workersOf(3, 8), 3);
});

test('the config: RT_TEST_WORKERS narrows the pin, never widens it', () => {
  assert.equal(ENV, 'RT_TEST_WORKERS');
  const at8 = (value) => testWorkers('50%', value === undefined ? {} : { RT_TEST_WORKERS: value }, 8);
  assert.equal(at8(undefined), '50%', 'unset: the pin, untouched, for vitest to resolve');
  for (const v of ['', ' ', '0', '-2', '2.5', 'two', '2 workers']) assert.equal(at8(v), '50%', JSON.stringify(v));
  assert.equal(at8('2'), 2);
  assert.equal(at8(' 3 '), 3);
  assert.equal(at8('4'), 4);
  assert.equal(at8('9'), 4, 'never above the pin');
});

// protects: the product's Vitest config (a seam of boundary.mjs) passes the same '50%' the budget is computed from
test("the config: the app's Vitest pin is the budget's", { skip: notHeld(inApp('vite.config.mjs')) }, () => {
  const config = read(inApp('vite.config.mjs'));
  assert.match(config, /^\s*maxWorkers: testWorkers\('50%'\),$/m, 'the pin stays written in the config');
  assert.match(config, /from '\.\.\/\.\.\/rational-trains\/train\/lane-budget\.mjs'/);
  assert.match(config, /A LANE MAY NARROW THE PIN, NEVER WIDEN IT \(#964\)/, 'the comment says why both exist');
});

// protects: the conductor gets the line for a lane's brief; a bad count is a usage error, not a budget
test('the brief line', () => {
  const run = (...args) => spawnSync(process.execPath, [BUDGET, ...args], { encoding: 'utf8' });
  const three = run('--lanes', '3', '--cores', '8');
  assert.equal(three.status, 0);
  assert.equal(three.stdout.trim(), `RT_TEST_WORKERS=2 ${OLD_SWITCH_PREFIX}TEST_WORKERS=2 (8 cores, 3 lanes: 8 ÷ 3 = 2, floor 2, at most the config's own 4)`);
  assert.equal(three.stdout.trim(), budgetLine({ cores: 8, lanes: 3 }));
  assert.match(run('--lanes', '1', '--cores', '8').stdout, new RegExp(`^RT_TEST_WORKERS=4 ${OLD_SWITCH_PREFIX}TEST_WORKERS=4 \\(8 cores, one lane: the config's own 50%, 4 workers, unchanged\\)$`, 'm'));
  for (const bad of [['--lanes', 'x'], ['--lanes', '0'], [], ['--lanes', '2', '--cores', '0']]) assert.equal(run(...bad).status, 64, bad.join(' '));
});

function standIns() {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-964-'));
  for (const [name, body] of [['nproc', 'echo 8'], ['pgrep', 'exit 1'], ['sleep', 'exit 0']]) fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GATE_')));
  const base = { ...env, PATH: `${bin}:${process.env.PATH}`, GATE_NO_BOARD: '1', GATE_LEFT_PCT: '50', GATE_WEEKLY_LEFT_PCT: '50' };
  const gate = (args, load) => spawnSync('bash', [GATE, ...args], { env: { ...base, GATE_LOADAVG: load }, encoding: 'utf8' });
  // A second bin where nproc says 6 (a ceiling that is not a whole number), and awk stands for one that
  // honours a comma locale: outside LC_ALL=C its numbers come out as "4,5" (no such locale need exist).
  const six = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-964-six-'));
  const awk = spawnSync('sh', ['-c', 'command -v awk'], { encoding: 'utf8' }).stdout.trim();
  fs.writeFileSync(path.join(six, 'nproc'), '#!/bin/sh\necho 6\n', { mode: 0o755 });
  fs.writeFileSync(path.join(six, 'awk'), `#!/bin/sh\nif [ "$LC_ALL" = C ]; then exec ${awk} "$@"; fi\nout=$(${awk} "$@"); st=$?\n[ -n "$out" ] && printf '%s\\n' "$out" | sed 's/\\([0-9]\\)\\.\\([0-9]\\)/\\1,\\2/g'\nexit $st\n`, { mode: 0o755 });
  return { gate, env: { ...base, PATH: `${six}:${base.PATH}` }, done: () => [bin, six].forEach((d) => fs.rmSync(d, { recursive: true, force: true })) };
}
const lastLine = (r) => r.stdout.trim().split('\n').at(-1);

test('the gate: a load above the ceiling is a WAIT, not a kill and a GO', () => {
  const s = standIns();
  try {
    const car = ['--train', '972', '--car', '964'];
    const night = s.gate(car, '7.20 5.10 3.00');
    assert.equal(night.status, 2, night.stdout);
    assert.equal(lastLine(night), 'GATE: WAIT (load 7.20 5.10 above 6, three quarters of 8 cores)');
    assert.match(night.stdout, /run the gate again in 10 minutes \(a running lane is never stopped\)/);
    assert.doesNotMatch(night.stdout, /killing Chromium/, 'under the core count the kill rule is unchanged: no kill');
    const five = s.gate(car, '5.00 6.50 4.00');
    assert.deepEqual([five.status, lastLine(five)], [2, 'GATE: WAIT (load 5.00 6.50 above 6, three quarters of 8 cores)']);
    assert.match(five.stdout, /load high .*killing Chromium/, 'the kill rule is the gate\'s as before, and no longer the end of it');
    const edge = s.gate(car, '6.00 6.00 6.00');
    assert.deepEqual([edge.status, lastLine(edge)], [0, 'GATE: GO'], 'at the ceiling, not above it');
    const quiet = s.gate([...car, '--lanes-running', '2'], '0.69 0.80 1.00');
    assert.deepEqual([quiet.status, lastLine(quiet)], [0, 'GATE: GO']);
    assert.match(quiet.stdout, /^load 0\.69 0\.80 1\.00 \(GATE_LOADAVG: stood in\) \/ 8 cores;/m);
    const six = spawnSync('bash', [GATE, ...car], { env: { ...s.env, LC_ALL: 'de_DE.UTF-8', GATE_LOADAVG: '10.5 3.0 2.0' }, encoding: 'utf8' });
    assert.equal(lastLine(six), 'GATE: WAIT (load 10.5 3.0 above 4.5, three quarters of 6 cores)');
    const check = s.gate(['--check'], '7.20 7.20 7.00');
    assert.deepEqual([check.status, lastLine(check)], [0, 'GATE: GO'], '--check reads the windows only');
    const low = spawnSync('bash', [GATE, ...car], { env: { ...process.env, GATE_NO_BOARD: '1', GATE_LEFT_PCT: '5', GATE_LOADAVG: '0.5 0.5 0.5' }, encoding: 'utf8' });
    assert.equal(lastLine(low), 'GATE: WAIT (<10% of the 5-hour window left)');
  } finally {
    s.done();
  }
});

test('the heartbeat reports the load', () => {
  const at = (m) => new Date(Date.parse('2026-10-14T01:00:00Z') + m * MIN);
  const first = loadSince(null, { avg: [9.5, 10.2, 11.0], cores: 8 }, { lanes: 3, now: at(0) });
  assert.deepEqual(first, { l1: 9.5, l5: 10.2, l15: 11, cores: 8, lanes: 3, workers: 2, overCoresMs: 0 }, 'no beat before: nothing to add yet');
  const prev = { at: at(0).toISOString(), load: first };
  assert.equal(loadSince(prev, { avg: [9, 10, 12], cores: 8 }, { lanes: 3, now: at(18) }).overCoresMs, 18 * MIN);
  assert.equal(loadSince(prev, { avg: [9, 10, 12], cores: 8 }, { lanes: 3, now: at(120) }).overCoresMs, MAX_OVER_STEP_MS, 'a long gap counts as one beat at most');
  assert.equal(loadSince(prev, { avg: [9, 10, 12], cores: 8 }, { lanes: 3, now: at(120), slept: { sleptMs: 100 * MIN } }).overCoresMs, 0, 'never across a sleep');
  assert.equal(loadSince({ ...prev, load: { overCoresMs: 40 * MIN } }, { avg: [2, 3, 7.9], cores: 8 }, { now: at(18) }).overCoresMs, 40 * MIN, 'under the cores: kept, not added to');
  assert.equal(loadSince(prev, { avg: [1, 1, 1], cores: 8 }, { lanes: 0, now: at(1) }).workers, 4, 'no lanes: the pin');
  assert.equal(loadSince(prev, { avg: [NaN, 1, 1], cores: 8 }), null);
  assert.equal(loadSince(prev, { avg: [1, 1, 1], cores: 0 }), null);
  assert.equal(loadText({ l1: 9.5, l5: 10.2, l15: 11, cores: 8, lanes: 3, workers: 2, overCoresMs: 62 * MIN }), 'load 9.5 10.2 11.0 / 8 cores; 3 lanes × 2 test workers; above the core count for 62 min of this train');
  assert.equal(loadText({ l1: 0.7, l5: 0.8, l15: 1, cores: 8, lanes: 1, workers: 4, overCoresMs: 0 }), 'load 0.7 0.8 1.0 / 8 cores; one lane, 4 test workers');
  assert.equal(loadText(null), '');
});

test('a beat keeps the load and the train\'s Lanes number', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beat-964-'));
  try {
    const opts = { gh: () => restCarsSaid([871, 872]), readStatusImpl: () => ({ status: 'In Progress' }), statusImpl: async () => {}, dir, clock: null };
    await beat(702, { ...opts, named: { 1: 871 }, now: new Date('2026-10-14T01:00:00Z'), load: { avg: [3, 3, 3], cores: 8 } });
    assert.equal(JSON.parse(fs.readFileSync(heartbeatFile(702, dir), 'utf8')).load.lanes, 1, 'held: one lane');
    const s = await beat(702, { ...opts, named: { 2: 872 }, trainLanes: 3, now: new Date('2026-10-14T01:15:00Z'), load: { avg: [10, 11, 12], cores: 8 } });
    assert.deepEqual([s.load.lanes, s.load.workers, s.load.overCoresMs], [3, 2, 15 * MIN]);
    const later = await beat(702, { ...opts, now: new Date('2026-10-14T01:30:00Z'), load: () => ({ avg: [1, 2, 4], cores: 8 }) });
    const hb = JSON.parse(fs.readFileSync(heartbeatFile(702, dir), 'utf8'));
    assert.deepEqual([hb.trainLanes, hb.load.lanes, hb.load.workers, hb.load.overCoresMs], [3, 3, 2, 15 * MIN]);
    assert.equal(later.line, '0 of 2 done; in progress: #871 (lane 1), #872 (lane 2)', 'the board line is as it was: the load is beside it');
    const broken = await beat(702, { ...opts, now: new Date('2026-10-14T01:45:00Z'), load: () => { throw new Error('no /proc'); } });
    assert.equal(broken.load, undefined, 'a load that cannot be read says nothing and stops nothing');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the heartbeat never acts on the load', () => {
  const src = read(`${systemPrefix()}train/heartbeat.mjs`);
  assert.doesNotMatch(src, /child_process|process\.kill|\bpkill\b|\bkill\s/);
});

test('the docs carry the budget, the ceiling and the audits', { skip: notHeld('CLAUDE.md') }, () => {
  const lanes = read('docs/designs/train-lanes.md');
  for (const words of ['RT_TEST_WORKERS', 'lane-budget.mjs --lanes', 'floor 2', '--train-lanes', 'three quarters of the cores', 'The audits finish before the first lane']) assert.ok(lanes.includes(words), `train-lanes.md: ${words}`);
  const claude = loadInstructions(root).text /* CLAUDE.md and its imports, #948 */;
  assert.match(claude, /A lane may narrow it, never widen it/);
  for (const t of ['.github/ISSUE_TEMPLATE/autopilot-train.md', '.github/ISSUE_TEMPLATE/ambulance-train.md']) {
    const text = read(t);
    const gate = text.slice(text.indexOf('## The gate before every car'), text.indexOf('## The mobile sweep before close-out'));
    assert.match(gate, /three quarters of the cores[^\n]*WAIT/, `${t}: the ceiling`);
  }
  assert.match(read('.github/ISSUE_TEMPLATE/ambulance-train.md'), /\*\*They finish before the first car starts\*\*/);
  assert.match(read('docs/designs/train-dispatcher.md'), /load ceiling/);
});
