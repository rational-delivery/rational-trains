// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { durationOf, limitedSync, pollUntil, processRows, refusalOf, running, stopOwned, superviseGroup } from '../../lib/supervise.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'supervise-1587-'));
const closed = (/** @type {import('node:child_process').ChildProcess} */ child) => new Promise((resolve) => child.once('close', resolve));
const gone = async (/** @type {number} */ pid) => (await pollUntil(() => (running(pid) ? null : true), { timeoutMs: 30_000, everyMs: 50 })).timedOut === false;
const pidIn = async (/** @type {string} */ file) => Number((await pollUntil(() => (fs.existsSync(file) && fs.readFileSync(file, 'utf8').trim()) || null, { timeoutMs: 30_000, everyMs: 20 })).value);
const killAll = (/** @type {number[]} */ pids) => pids.forEach((p) => { try { process.kill(p, 'SIGKILL'); } catch { /* gone already */ } });

// protects: an overdue command and its children stop at its deadline with no heartbeat and nothing else running (G2)
test('#1587 a deadline stops the whole group by itself, TERM then KILL', async () => {
  const dir = tmp();
  try {
    const grandchild = path.join(dir, 'grandchild');
    const { child, state } = superviseGroup('sh', ['-c', `trap "" TERM; sleep 60 & echo $! > ${grandchild}; while :; do sleep 1; done`], { stdio: 'ignore', limitMs: 400, graceMs: 400 });
    const pid = await pidIn(grandchild);
    await closed(child);
    assert.equal(state.timedOut, true);
    assert.ok(await gone(pid), `the grandchild ${pid} outlived its group`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: a supervisor stopped by a signal takes a TERM-resistant group with it, its own deadline gone (PR #1612's C1)
test('#1587 tiedTo: a signal to the caller kills the group it ties', async () => {
  const dir = tmp();
  try {
    const [grandchild, tied] = [path.join(dir, 'grandchild'), path.join(dir, 'tied')];
    const supervise = new URL('../../lib/supervise.mjs', import.meta.url).href;
    const script = `import fs from 'node:fs';
import { superviseGroup, tiedTo } from ${JSON.stringify(supervise)};
const { pgid } = superviseGroup('sh', ['-c', 'trap "" TERM; sleep 60 & echo $! > ${grandchild}; wait'], { stdio: 'ignore', limitMs: 60_000 });
tiedTo(pgid);
fs.writeFileSync(${JSON.stringify(tied)}, String(pgid));
setInterval(() => {}, 1000);`;
    const caller = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: 'ignore' });
    const pid = await pidIn(grandchild);
    await pidIn(tied);
    caller.kill('SIGTERM');
    await closed(caller);
    assert.ok(await gone(pid), `the grandchild ${pid} outlived its caller`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: a command that floods its caller ending its supervisor alone, what it started left running (process)
test('#2854 limitedSync: past maxBuffer the whole group ends, and the error is ENOBUFS', () => {
  const dir = tmp();
  const helper = path.join(dir, 'helper');
  try {
    const flood = `sleep 600 < /dev/null > /dev/null 2>&1 & echo $! > ${helper}; exec yes`;
    const r = limitedSync('sh', ['-c', flood], { encoding: 'utf8', maxBuffer: 100_000 }, { limitMs: 60_000, step: 'the flood' });
    assert.equal(r.status, null);
    assert.deepEqual([r.error?.code, r.error?.message], ['ENOBUFS', 'the flood wrote more than 100000 bytes, so it was stopped']);
    assert.equal(running(Number(fs.readFileSync(helper, 'utf8'))), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: a caller's preload breaking the supervisor's own streams, or the command run without that preload (process)
test('#2854 limitedSync: NODE_OPTIONS reach the command and never its supervisor', () => {
  const dir = tmp();
  try {
    const preload = path.join(dir, 'preload.mjs');
    fs.writeFileSync(preload, "process.stdout.write('preloaded ');\n");
    const r = limitedSync(process.execPath, ['-e', "process.stdout.write('ran')"], { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: `--import=${preload}` } }, { limitMs: 60_000 });
    assert.deepEqual([r.status, r.stdout, r.error], [0, 'preloaded ran', undefined], r.stderr);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: a value a probe brings back after the deadline is the deadline's
test('#1587 pollUntil: a late value times out', async () => {
  const late = await pollUntil(() => {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30);
    return 'done';
  }, { timeoutMs: 5, everyMs: 1 });
  assert.deepEqual([late.timedOut, late.value], [true, null]);
});

// protects: GNU timeout's durations, and none where the text is no duration
test('#1587 durationOf', () => {
  assert.deepEqual(['90', '1.5m', '2h', '.5s', '1d', 'x', '', '5ms', '-1'].map(durationOf), [90_000, 90_000, 7_200_000, 500, 86_400_000, null, null, null, null]);
});

// protects: a group is registered for its owner while it runs, with the start that tells a reused pid apart (G1)
test('#1587 the group is registered at its start and forgotten at its close', async () => {
  const registry = tmp();
  try {
    const { child, pgid } = superviseGroup('sleep', ['0.5'], { stdio: 'ignore', owner: '1587', registry });
    const record = JSON.parse(fs.readFileSync(path.join(registry, `${pgid}.json`), 'utf8'));
    assert.deepEqual([record.pid, record.owner, typeof record.started], [pgid, '1587', 'string']);
    assert.equal(record.started, processRows()?.find((r) => r.pid === pgid)?.started);
    await closed(child);
    assert.equal(fs.existsSync(path.join(registry, `${pgid}.json`)), false);
  } finally {
    fs.rmSync(registry, { recursive: true, force: true });
  }
});

// protects: only the registered owner stops a group, and it takes the leader's children with it
test('#1587 stopOwned: unregistered, another owner and a reused pid are refused; the owner stops the tree', async () => {
  const registry = tmp();
  const pids = [];
  try {
    const stray = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' });
    pids.push(stray.pid ?? 0);
    assert.match((await stopOwned(registry, { pid: stray.pid ?? 0, owner: '1587' })).refused ?? '', /no group registered/);
    assert.ok(running(stray.pid ?? 0));

    const grandchild = path.join(registry, 'grandchild.pid');
    const { child, pgid } = superviseGroup('sh', ['-c', `trap "" TERM; sleep 30 & echo $! > ${grandchild}; wait`], { stdio: 'ignore', owner: '1587', registry });
    pids.push(pgid);
    const inner = await pidIn(grandchild);
    pids.push(inner);
    assert.match((await stopOwned(registry, { pid: pgid, owner: '1588' })).refused ?? '', /another owner/);
    const record = path.join(registry, `${pgid}.json`);
    const real = fs.readFileSync(record, 'utf8');
    fs.writeFileSync(record, real.replace(/"started":"[^"]*"/, '"started":"Thu Jan  1 00:00:00 1970"'));
    assert.match((await stopOwned(registry, { pid: pgid, owner: '1587' })).refused ?? '', /another process/);
    fs.writeFileSync(record, real);
    assert.ok(running(pgid) && running(inner));

    const stopped = await stopOwned(registry, { pid: pgid, owner: '1587', graceMs: 300 });
    assert.deepEqual(stopped, { stopped: true, killed: true });
    await closed(child);
    assert.ok(await gone(inner));
    assert.ok(running(stray.pid ?? 0), 'a process outside the group is untouched');
  } finally {
    killAll(pids);
    fs.rmSync(registry, { recursive: true, force: true });
  }
});

// protects: a registered group that holds the caller is refused, and the caller and its siblings live on
test('#1587 stopOwned refuses a group shared with the caller', async () => {
  const registry = tmp();
  const pids = [];
  try {
    const files = ['caller', 'sibling'].map((n) => path.join(registry, `${n}.pid`));
    const { pgid } = superviseGroup('sh', ['-c', `sleep 30 & echo $! > ${files[0]}; sleep 30 & echo $! > ${files[1]}; wait`], { stdio: 'ignore', owner: '1587', registry });
    pids.push(pgid);
    const [caller, sibling] = [await pidIn(files[0]), await pidIn(files[1])];
    pids.push(caller, sibling);
    assert.match((await stopOwned(registry, { pid: pgid, owner: '1587', self: caller })).refused ?? '', /holds the caller/);
    assert.ok([pgid, caller, sibling].every(running), 'nothing was signalled');
    assert.equal(refusalOf(registry, { pid: pgid, owner: '1587', rows: null }), 'the process list cannot be read');
  } finally {
    killAll(pids);
    fs.rmSync(registry, { recursive: true, force: true });
  }
});
