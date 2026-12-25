// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { leaderOver, pollUntil, processRows, running } from '../../lib/supervise.mjs';
import { KIND, watch, watchLines } from '../../train/lane-watch.mjs';
import { main as laneRun, parseRun } from '../../train/lane-run.mjs';
import { EXIT, laneGroups, laneStop, parseStop, REASONS, registryOf } from '../../train/lane-stop.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'lane-stop-1588-'));
const gone = async (/** @type {number} */ pid) => (await pollUntil(() => (running(pid) ? null : true), { timeoutMs: 30_000, everyMs: 50 })).timedOut === false;
const pidIn = async (/** @type {string} */ file) => Number((await pollUntil(() => (fs.existsSync(file) && fs.readFileSync(file, 'utf8').trim()) || null, { timeoutMs: 30_000, everyMs: 20 })).value);
const recordIn = async (/** @type {string} */ registry) => (await pollUntil(() => (fs.existsSync(registry) && fs.readdirSync(registry)[0]) || null, { timeoutMs: 30_000, everyMs: 20 })).value;
const killAll = (/** @type {number[]} */ pids) => pids.forEach((p) => { try { process.kill(p, 'SIGKILL'); } catch { /* gone already */ } });
const STUBBORN = (/** @type {string} */ file) => ['-c', `trap "" TERM; sleep 60 & echo $! > ${file}; while :; do sleep 1; done`];

/** A stand-in lane step under lane-run.mjs, registered for `car`; its grandchild's pid and the run's end. */
async function standIn(/** @type {string} */ dir, /** @type {{ car?: number, timeout?: string, env?: NodeJS.ProcessEnv }} */ { car = 4242, timeout = '1h', env = { ...process.env, RT_STEP_CEILING_MIN: '45' } } = {}) {
  const registry = path.join(dir, 'groups');
  const grandchild = path.join(dir, `grandchild-${car}`);
  const notices = [];
  const ended = laneRun(['--car', String(car), '--timeout', timeout, '--', 'sh', ...STUBBORN(grandchild)], { env, registry, stdio: 'ignore', notice: (n) => notices.push(n) });
  const name = await recordIn(registry);
  return { registry, ended, notices, leader: Number(String(name).replace('.json', '')), grandchild: await pidIn(grandchild) };
}

// protects: an overdue lane step and its TERM-proof children stop by lane-run's own timer, with no heartbeat (G2)
test('#1588 lane-run: a step past its deadline stops with its whole group, by itself', async () => {
  const dir = tmp();
  try {
    const { registry, ended, notices, grandchild } = await standIn(dir, { timeout: '1s' });
    assert.equal(await ended, 124);
    assert.ok(await gone(grandchild), `the grandchild ${grandchild} outlived its step`);
    assert.deepEqual(fs.readdirSync(registry), [], 'the registration ends with its group');
    assert.deepEqual(notices, [], 'a --timeout of its own is the lane\'s, not a block');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: RT_STEP_CEILING_MIN caps a longer --timeout, and the CLI runs a command to its own exit
test('#1588 lane-run: the ceiling caps --timeout; the command\'s exit is its own', async () => {
  const dir = tmp();
  try {
    const { registry, ended, leader, grandchild } = await standIn(dir, { env: { ...process.env, RT_STEP_CEILING_MIN: '1' } });
    const record = JSON.parse(fs.readFileSync(path.join(registry, `${leader}.json`), 'utf8'));
    assert.deepEqual([record.owner, Date.parse(record.deadline) - Date.parse(record.at)], ['car:4242', 60_000]);
    assert.equal((await laneStop({ car: 4242, pid: leader, registry, graceMs: 300, tell: () => null })).exit, EXIT.stopped);
    await ended;
    assert.ok(await gone(grandchild));
    const cli = spawnSync(process.execPath, [path.join(ROOT, 'train/lane-run.mjs'), '--car', '4242', '--', 'sh', '-c', 'exit 7'], { encoding: 'utf8', env: { ...process.env, HOME: dir }, timeout: 30_000 });
    assert.equal(cli.status, 7, cli.stderr);
    assert.equal(spawnSync(process.execPath, [path.join(ROOT, 'train/lane-run.mjs'), '--car', '4242', 'sh'], { encoding: 'utf8', env: { ...process.env, HOME: dir } }).status, 64);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: a step whose registration cannot be written never runs on unsupervised (PR #1613's S1, C2)
test('#1588 lane-run: a registration that fails kills the command it started', async () => {
  const dir = tmp();
  try {
    const blocked = path.join(dir, 'a-file');
    fs.writeFileSync(blocked, '');
    const late = path.join(dir, 'late');
    await assert.rejects(laneRun(['--car', '4242', '--', 'sh', '-c', `sleep 2; touch ${late}`], { registry: path.join(blocked, 'groups'), stdio: 'ignore', notice: () => null }));
    await new Promise((resolve) => setTimeout(resolve, 3000));
    assert.equal(fs.existsSync(late), false, 'the command ran on with no ceiling');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: a group the step started itself (timeout.mjs, local-run.sh) stops with it, at the ceiling and on a stop (C1)
test('#1588 nested groups end with their step, at its deadline and by lane-stop', async () => {
  const dir = tmp();
  const nested = (/** @type {string} */ file) => ['--', process.execPath, path.join(ROOT, 'lib/timeout.mjs'), '0', 'sh', ...STUBBORN(file)];
  try {
    const registry = path.join(dir, 'groups');
    const first = path.join(dir, 'first');
    const ended = laneRun(['--car', '4242', '--timeout', '1s', ...nested(first)], { registry, stdio: 'ignore', notice: () => null });
    const one = await pidIn(first);
    assert.equal(await ended, 124);
    assert.ok(await gone(one), `the nested grandchild ${one} outlived the step's deadline`);
    const second = path.join(dir, 'second');
    const again = laneRun(['--car', '4242', ...nested(second)], { env: { ...process.env, RT_STEP_CEILING_MIN: '45' }, registry, stdio: 'ignore', notice: () => null });
    const two = await pidIn(second);
    const leader = Number(String(await recordIn(registry)).replace('.json', ''));
    assert.equal((await laneStop({ car: 4242, pid: leader, registry, graceMs: 300, tell: () => null })).exit, EXIT.stopped);
    await again;
    assert.ok(await gone(two), `the nested grandchild ${two} outlived lane-stop`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: a lane-run stopped by a signal takes the groups its step started with it, and forgets its record (#1616)
test('#1616 lane-run stopped by TERM: its nested groups go too, and its record with them', async () => {
  const dir = tmp();
  const file = path.join(dir, 'grandchild');
  const records = () => fs.readdirSync(dir, { recursive: true }).map(String).filter((p) => p.includes('lane-groups') && p.endsWith('.json'));
  const run = spawn(process.execPath, [path.join(ROOT, 'train/lane-run.mjs'), '--car', '4242', '--', process.execPath, path.join(ROOT, 'lib/timeout.mjs'), '0', 'sh', ...STUBBORN(file)], { stdio: 'ignore', env: { ...process.env, HOME: dir, RT_STEP_CEILING_MIN: '45' } });
  let [grandchild, nested] = [0, 0];
  try {
    grandchild = await pidIn(file);
    nested = processRows()?.find((r) => r.pid === grandchild)?.pgid ?? 0;
    assert.equal(records().length, 1, 'the step is registered');
    run.kill('SIGTERM');
    await new Promise((resolve) => run.once('close', resolve));
    assert.ok(await gone(grandchild), `the nested grandchild ${grandchild} outlived lane-run`);
    assert.deepEqual(records(), [], 'the record ends with the step');
  } finally {
    killAll([Number(run.pid), grandchild, -nested].filter(Boolean));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: a lane-run stopped in its deadline's grace still takes the nested group whose leader has gone (#1616, PR #1617's C2)
test('#1616 lane-run stopped by TERM in its grace: the deadline\'s snapshot is killed too', async () => {
  const dir = tmp();
  const file = path.join(dir, 'grandchild');
  const leaderOf = () => fs.readdirSync(dir, { recursive: true }).map(String).find((p) => p.includes('lane-groups') && p.endsWith('.json'));
  const script = `require('child_process').spawn('sh', ${JSON.stringify(STUBBORN(file))}, { detached: true, stdio: 'ignore' }).unref(); setInterval(() => {}, 1000);`;
  const run = spawn(process.execPath, [path.join(ROOT, 'train/lane-run.mjs'), '--car', '4242', '--timeout', '1s', '--', process.execPath, '-e', script], { stdio: 'ignore', env: { ...process.env, HOME: dir, RT_STEP_CEILING_MIN: '45' } });
  const closed = new Promise((resolve) => run.once('close', (_code, signal) => resolve(signal)));
  let [grandchild, nested] = [0, 0];
  try {
    grandchild = await pidIn(file);
    nested = processRows()?.find((r) => r.pid === grandchild)?.pgid ?? 0;
    const leader = Number(path.basename(String(leaderOf())).replace('.json', ''));
    assert.ok(await gone(leader), 'the deadline stopped the step\'s leader');
    run.kill('SIGTERM');
    assert.equal(await closed, 'SIGTERM', 'lane-run was stopped in its grace, before its own KILL');
    assert.ok(await gone(grandchild), `the nested grandchild ${grandchild} outlived lane-run`);
  } finally {
    killAll([Number(run.pid), grandchild, -nested].filter(Boolean));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** A step that says it was TERMed, under lane-run.mjs from the command line; `lane` under a --lane run of its own. */
function signalled(/** @type {string} */ dir, /** @type {string} */ name, /** @type {boolean} */ lane) {
  const [file, said] = [path.join(dir, `step-${name}`), path.join(dir, `termed-${name}`)];
  const step = [path.join(ROOT, 'train/lane-run.mjs'), '--car', '4243', '--', 'sh', '-c', `trap 'echo term > "${said}"; exit 0' TERM; sleep 60 & echo $$ > "${file}"; wait`];
  const args = lane ? [path.join(ROOT, 'train/lane-run.mjs'), '--lane', '--car', '4243', '--', process.execPath, ...step] : step;
  const run = spawn(process.execPath, args, { stdio: 'ignore', env: { ...process.env, HOME: dir, RT_STEP_CEILING_MIN: '45' } });
  const closed = new Promise((resolve) => run.once('close', (_code, signal) => resolve(signal)));
  return { run, closed, said, step: () => pidIn(file) };
}

// protects: [1836-788a60] [2286-89d842] a lane-run or a whole --lane stopped by a signal leaves its step running, or KILLs it with no TERM first
test('[1836-788a60] lane-run stopped by TERM, INT or HUP ends its step TERM first, KILL after the grace, before it exits by that signal; --lane too', async () => {
  const dir = tmp();
  const records = () => fs.readdirSync(dir, { recursive: true }).map(String).filter((p) => p.includes('lane-groups') && p.endsWith('.json'));
  const left = [];
  try {
    for (const [signal, lane] of /** @type {const} */ ([['SIGTERM', false], ['SIGINT', false], ['SIGHUP', false], ['SIGTERM', true]])) {
      const s = signalled(dir, `${signal}-${lane}`, lane);
      left.push(Number(s.run.pid));
      const step = await s.step();
      left.push(step);
      const registered = await pollUntil(() => (records().length === (lane ? 2 : 1) ? true : null), { timeoutMs: 30_000, everyMs: 20 });
      assert.equal(registered.timedOut, false, `${signal}: every lane-run registered its group`);
      s.run.kill(signal);
      assert.equal(await s.closed, signal, `lane-run exits by ${signal}`);
      assert.equal(fs.readFileSync(s.said, 'utf8').trim(), 'term', `${signal}${lane ? ' to a --lane' : ''}: the step was TERMed before any KILL`);
      assert.ok(await gone(step), `${signal}: the step ${step} outlived lane-run`);
      assert.deepEqual(records(), [], 'every record ends with its group');
      fs.rmSync(s.said);
    }
    assert.match(fs.readFileSync(path.join(ROOT, 'docs/designs/train-lanes.md'), 'utf8').replace(/\s+/g, ' '), /A SIGKILL of lane-run itself is the one stop it cannot catch/);
  } finally {
    killAll(left);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: [1836-788a60] a second signal in the grace, after the step's leader has gone, leaving its detached TERM-proof group running (PR #1895's C1)
test('[1836-788a60] a second TERM in the grace KILLs the groups the first one saw, though the step\'s leader has gone and lane-run has let it go', async () => {
  const dir = tmp();
  const file = path.join(dir, 'grandchild');
  const leaderOf = () => fs.readdirSync(dir, { recursive: true }).map(String).find((p) => p.includes('lane-groups') && p.endsWith('.json'));
  const script = `require('child_process').spawn('sh', ${JSON.stringify(STUBBORN(file))}, { detached: true, stdio: 'ignore' }).unref(); setInterval(() => {}, 1000);`;
  const run = spawn(process.execPath, [path.join(ROOT, 'train/lane-run.mjs'), '--car', '4243', '--', process.execPath, '-e', script], { stdio: 'ignore', env: { ...process.env, HOME: dir, RT_STEP_CEILING_MIN: '45' } });
  const closed = new Promise((resolve) => run.once('close', (_code, signal) => resolve(signal)));
  let [grandchild, nested] = [0, 0];
  try {
    grandchild = await pidIn(file);
    nested = processRows()?.find((r) => r.pid === grandchild)?.pgid ?? 0;
    const leader = Number(path.basename(String((await pollUntil(() => leaderOf() ?? null, { timeoutMs: 30_000, everyMs: 20 })).value)).replace('.json', ''));
    run.kill('SIGTERM');
    assert.ok(await gone(leader), 'the first TERM ends the step\'s leader');
    run.kill('SIGTERM');
    assert.equal(await closed, 'SIGTERM');
    assert.ok(await gone(grandchild), `the detached grandchild ${grandchild} outlived a second signal`);
  } finally {
    killAll([Number(run.pid), grandchild, -nested].filter(Boolean));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: [2286-89d842] a signal that reaches lane-run once its group is registered, before its hooks, leaving the step running
test('[2286-89d842] lane-run signalled the moment its group is registered still ends that group before it exits by the signal', async () => {
  const dir = tmp();
  const left = [];
  try {
    for (const signal of /** @type {const} */ (['SIGTERM', 'SIGINT', 'SIGHUP', 'SIGTERM', 'SIGINT', 'SIGHUP'])) {
      const home = fs.mkdtempSync(path.join(dir, 'run-'));
      const run = spawn(process.execPath, [path.join(ROOT, 'train/lane-run.mjs'), '--car', '4243', '--', 'sleep', '60'], { stdio: 'ignore', env: { ...process.env, HOME: home, RT_STEP_CEILING_MIN: '45' } });
      left.push(Number(run.pid));
      const closed = new Promise((resolve) => run.once('close', (_code, s) => resolve(s)));
      const record = await pollUntil(() => fs.readdirSync(home, { recursive: true }).map(String).find((p) => p.includes('lane-groups') && p.endsWith('.json')) ?? null, { timeoutMs: 30_000, everyMs: 0 });
      assert.equal(record.timedOut, false, 'lane-run registered its group');
      const step = Number(path.basename(String(record.value), '.json'));
      left.push(step);
      run.kill(signal);
      assert.equal(await closed, signal, `lane-run exits by ${signal}`);
      assert.ok(await gone(step), `${signal} at the registration: the step ${step} outlived lane-run`);
    }
  } finally {
    killAll(left);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: lane-stop ends a registered group and only it; the caller and an unrelated sibling live on (G1)
test('#1588 lane-stop: a registered group stops, TERM then KILL, with one notice and no command', async () => {
  const dir = tmp();
  const sibling = spawn('sh', ['-c', 'sleep 60'], { detached: true, stdio: 'ignore' });
  try {
    const { registry, ended, leader, grandchild } = await standIn(dir);
    /** @type {[number | null, number, string][]} */
    const told = [];
    const r = await laneStop({ car: 4242, pid: leader, reason: 'ceiling', train: 1571, registry, graceMs: 300, tell: (train, car, text) => told.push([train, car, text]) });
    assert.deepEqual([r.exit, r.line], [EXIT.stopped, `lane-stop: car #4242's group ${leader} stopped (TERM, then KILL), ${REASONS.ceiling}`]);
    await ended;
    assert.ok(await gone(grandchild));
    assert.deepEqual(told, [[1571, 4242, `⛔ BLOCK #1571 car #4242: its command group (pid ${leader}, 0 min) was stopped, ${REASONS.ceiling}. Re-route the car or block it.`]]);
    assert.ok(!told[0][2].includes('sleep') && !told[0][2].includes('trap'), 'the notice never carries the command');
    assert.equal(running(Number(sibling.pid)), true, 'the unrelated sibling lives');
    assert.equal(running(process.pid), true);
  } finally {
    killAll([Number(sibling.pid)]);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: an unregistered group, another car's, and one shared with the caller are refused and left running (G1)
test('#1588 lane-stop: what is not the car\'s own group is refused, nothing signalled', async () => {
  const dir = tmp();
  const sibling = spawn('sh', ['-c', 'sleep 60'], { detached: true, stdio: 'ignore' });
  try {
    const { registry, ended, leader, grandchild } = await standIn(dir);
    const told = [];
    const tell = () => told.push(1);
    const unregistered = await laneStop({ car: 4242, pid: Number(sibling.pid), registry, tell });
    assert.deepEqual(unregistered, { exit: EXIT.refused, line: `lane-stop: refused for car #4242: pid ${sibling.pid} leads no group registered at its start; nothing was signalled` });
    assert.match((await laneStop({ car: 4243, pid: leader, registry, tell })).line, /registered for another owner/);
    assert.match((await laneStop({ car: 4242, pid: leader, registry, self: grandchild, tell })).line, /holds the caller or one of its parents/);
    assert.deepEqual([told.length, running(Number(sibling.pid)), running(leader), running(grandchild)], [0, true, true, true]);
    assert.equal((await laneStop({ car: 4242, pid: leader, registry, graceMs: 300, tell })).exit, EXIT.stopped);
    await ended;
    const cli = spawnSync(process.execPath, [path.join(ROOT, 'train/lane-stop.mjs'), '--car', '4242', '--pid', String(sibling.pid)], { encoding: 'utf8', env: { ...process.env, HOME: dir }, timeout: 30_000 });
    assert.deepEqual([cli.status, running(Number(sibling.pid))], [EXIT.refused, true], cli.stderr);
  } finally {
    killAll([Number(sibling.pid)]);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: the two tools' arguments: a typo is a usage error, never a stop or a run
test('#1588 the arguments of lane-stop and lane-run', () => {
  assert.deepEqual(parseStop(['--car', '1588', '--pid', '77']), { car: 1588, pid: 77, reason: 'stuck', train: null });
  for (const argv of [['--car', '1588'], ['--car', 'x', '--pid', '1'], ['--car', '1', '--pid', '1', '--reason', 'rm -rf'], ['--car', '1', '--pid', '0']]) assert.equal(typeof parseStop(argv), 'string', argv.join(' '));
  assert.throws(() => parseStop(['--car', '1', '--pid', '2', '--signal', 'KILL']));
  assert.deepEqual(parseRun(['--car', '1588', '--', 'ci/cloud-test.sh', '-x']), { car: 1588, timeoutMs: null, command: 'ci/cloud-test.sh', args: ['-x'] });
  for (const argv of [['--car', '1588'], ['--car', '1588', '--'], ['--', 'x'], ['--car', '1', '--timeout', '0', '--', 'x'], ['--car', '1', '--timeout', 'soon', '--', 'x']]) assert.equal(typeof parseRun(argv), 'string', argv.join(' '));
  assert.ok(registryOf('/s').endsWith('/s/lane-groups'));
});

// protects: a step that must run in the car's worktree chained as cd <worktree> && <command>, refused by auto mode (#2110)
test('#2110 lane-run --in runs the command in that folder; a folder that is not there is a usage error', async () => {
  const dir = fs.realpathSync(tmp());
  try {
    assert.deepEqual(parseRun(['--car', '2110', '--in', dir, '--', 'pwd']), { car: 2110, timeoutMs: null, cwd: dir, command: 'pwd', args: [] });
    assert.match(String(parseRun(['--car', '2110', '--in', path.join(dir, 'none'), '--', 'pwd'])), /^--in is a folder to run the command in/);
    const registry = path.join(dir, 'groups');
    const out = path.join(dir, 'out');
    const exit = await laneRun(['--car', '2110', '--in', dir, '--', 'sh', '-c', `pwd > ${out}`], { registry, stdio: 'ignore', ceilingMs: 60_000 });
    assert.deepEqual([exit, fs.readFileSync(out, 'utf8').trim()], [0, dir]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: the lane watch reports each registered step by its ceiling and flags one its supervisor let pass (G2)
test('#1588 the lane watch reports a step\'s ceiling and flags it once past', async () => {
  const dir = tmp();
  try {
    const { registry, ended, leader } = await standIn(dir);
    const now = Date.now();
    assert.deepEqual(laneGroups({ registry, now }), [{ car: 4242, pid: leader, minutes: 0, ceilingMinutes: 45, overdue: false }]);
    assert.equal(laneGroups({ registry, now: now + 47 * 60_000 })[0].overdue, true);
    assert.deepEqual(laneGroups({ registry, rows: [] }), [], 'a leader gone is no step');
    assert.equal((await laneStop({ car: 4242, pid: leader, registry, graceMs: 300, tell: () => null })).exit, EXIT.stopped);
    await ended;
    const io = { mtime: () => null, prUpdated: () => null, activity: () => ({ at: null, unread: [] }), logsAt: () => null };
    const w = watch({ procs: [], root: null, prefix: 'x-wt-', lanes: { 1: 4242 }, io, groups: [{ car: 4242, pid: 77, minutes: 50, ceilingMinutes: 45, overdue: true }, { car: 9, pid: 78, minutes: 3, ceilingMinutes: 45, overdue: false }] });
    assert.deepEqual(w.steps, [{ lane: '1', car: 4242, pid: 77, minutes: 50, ceilingMinutes: 45 }, { lane: null, car: 9, pid: 78, minutes: 3, ceilingMinutes: 45 }]);
    assert.deepEqual(w.flags.map((f) => [f.kind, f.pid, f.lane, f.car, f.minutes]), [[KIND.overdue, 77, '1', 4242, 50]]);
    assert.match(w.flags[0].route, /lane-stop\.mjs --car <car> --pid <pid> --reason ceiling/);
    assert.ok(watchLines(w).includes('lane 1 (#4242): a step under lane-run.mjs (pid 77) for 50 min of its 45 min ceiling'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: auto mode lets the conductor run lane-stop, and no rule allows a general kill or a wrapped command
test("#1588 this repository's .claude/settings.json allows lane-stop.mjs alone, beside the self-wait hook", () => {
  const settings = JSON.parse(fs.readFileSync(path.join(ROOT, '.claude/settings.json'), 'utf8'));
  assert.deepEqual(settings.permissions, { allow: ['Bash(node train/lane-stop.mjs:*)'] });
  assert.deepEqual(settings.hooks.PreToolUse.map((/** @type {any} */ e) => e.hooks[0].command), ['node "$CLAUDE_PROJECT_DIR/hooks/self-wait-guard.mjs"']);
  assert.ok(!JSON.stringify(settings).match(/kill|lane-run/), 'never a general kill, never lane-run, which would allow any command it wraps');
});

// protects: every lane and conductor is told the rule and the route
test('#1588 the brief and the conductor rules: every wait ends by its event, its timeout or the ceiling', () => {
  const read = (/** @type {string} */ p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\s+/g, ' ');
  assert.match(read('prompts/lane/brief.txt'), /\{\{rt\}\}train\/lane-run\.mjs --car \{\{car\}\} -- <command>.*every wait ends: by its event, its timeout or the ceiling/);
  for (const p of ['instructions/trains.md', 'docs/designs/train-lanes.md']) {
    const text = read(p);
    for (const words of ['train/lane-run.mjs --car', 'RT_STEP_CEILING_MIN', 'train/lane-stop.mjs --car']) assert.ok(text.includes(words), `${p}: ${words}`);
  }
});

// protects: [2340-1bbafc] a load in a group its step started (timeout.mjs) refused, or a stale record's reused pid stopped (process)
test('[2340-1bbafc] lane-stop: a pid in a nested group resolves to the step registered above it; a record of another process stops nothing', async () => {
  const dir = tmp();
  try {
    const registry = path.join(dir, 'groups');
    const file = path.join(dir, 'nested');
    const ended = laneRun(['--car', '4242', '--', process.execPath, path.join(ROOT, 'lib/timeout.mjs'), '0', 'sh', ...STUBBORN(file)], { env: { ...process.env, RT_STEP_CEILING_MIN: '45' }, registry, stdio: 'ignore', notice: () => null });
    const nested = await pidIn(file);
    const record = path.join(registry, String(await recordIn(registry)));
    const leader = Number(path.basename(record, '.json'));
    assert.equal(leaderOver(registry, nested), leader);
    const kept = fs.readFileSync(record, 'utf8');
    fs.writeFileSync(record, JSON.stringify({ ...JSON.parse(kept), started: 'before' }));
    const stale = await laneStop({ car: 4242, pid: nested, registry, graceMs: 300, tell: () => null });
    assert.deepEqual([stale.exit, running(nested)], [EXIT.refused, true]);
    fs.writeFileSync(record, kept);
    const r = await laneStop({ car: 4242, pid: nested, registry, graceMs: 300, tell: () => null });
    assert.deepEqual([r.exit, r.line.includes(`group ${leader} stopped`)], [EXIT.stopped, true], r.line);
    await ended;
    assert.ok(await gone(nested));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: [2340-1bbafc] a walk up the processes that never ends, or finds a group where the list cannot be read (unit)
test('[2340-1bbafc] the group over a pid: the nearest one registered, none over a loop or an unread list', () => {
  const dir = tmp();
  try {
    for (const pid of [10, 20]) fs.writeFileSync(path.join(dir, `${pid}.json`), '{}');
    const row = (/** @type {number} */ pid, /** @type {number} */ ppid, /** @type {number} */ pgid) => ({ pid, ppid, pgid, started: '1' });
    const rows = [row(10, 1, 10), row(20, 10, 20), row(21, 20, 21), row(30, 31, 30), row(31, 30, 30)];
    assert.deepEqual([21, 20, 10, 30, 99].map((pid) => leaderOver(dir, pid, rows)), [20, 20, 10, null, null]);
    assert.equal(leaderOver(dir, 10, null), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
