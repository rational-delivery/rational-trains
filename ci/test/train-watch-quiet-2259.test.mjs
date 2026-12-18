import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { systemRoot } from '../../lib/system-root.mjs';
import { viewUntil, SNAPSHOT_STALE_MIN } from '../../train/watch/train-follow.mjs';

const WATCH = path.join(systemRoot(), 'train/watch/train-watch');
const ok = (cmd, args) => spawnSync(cmd, args).status === 0;
const NO_TTY = (process.platform !== 'linux' || !ok('script', ['--version'])) && 'no script(1) for a terminal';
const NO_TMUX = NO_TTY || (!ok('tmux', ['-V']) && 'no tmux');
const TRAIN = 4242;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, cond, ms = 20_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (cond()) return;
  assert.fail(`timed out waiting for ${what}`);
};
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();

/** A home with a snapshot whose status has no running train (so the view's status read never rewrites it), a node that logs each run, a fixed load and memory, and the view's env. */
function rig(snap) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'watch-2259-'));
  const bin = path.join(dir, 'bin');
  const state = path.join(dir, 'state');
  const log = path.join(dir, 'node.log');
  for (const d of [bin, state]) fs.mkdirSync(d);
  fs.writeFileSync(path.join(state, 'snapshot.json'), JSON.stringify({ ...snap, status: { trains: [], ...snap.status } }));
  fs.writeFileSync(path.join(bin, 'node'), `#!/bin/sh\nprintf '%s\\n' "$*" >> "$NODE_LOG"\nexec '${process.execPath}' "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'free'), '#!/bin/sh\necho "Mem: 16000 4000"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'loadavg'), '0.50 0.40 0.30 1/100 1\n');
  const id = `${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  const env = { ...process.env, HOME: dir, PATH: `${bin}:${process.env.PATH}`, TRAIN_WATCH_STATE_DIR: state, TRAIN_WATCH_SOCKET: `rt2259c-${id}`, TRAIN_WATCH_LOADAVG: path.join(dir, 'loadavg'), TERM: 'xterm', COLUMNS: '160', LINES: '40', NODE_LOG: log };
  for (const k of ['TMUX', 'TMUX_PANE', 'RT_DEPLOYMENT', 'TRAIN_WATCH_IDLE_S']) delete env[k];
  const nodes = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : []);
  const view = `rt2259v-${id}`;
  const tmux = (sock, ...args) => spawnSync('tmux', ['-L', sock, '-f', '/dev/null', ...args], { env, encoding: 'utf8' });
  const done = () => {
    for (const s of [view, env.TRAIN_WATCH_SOCKET]) tmux(s, 'kill-server');
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { env, nodes, view, tmux, conductor: (...a) => tmux(env.TRAIN_WATCH_SOCKET, ...a), done };
}

/** The view in a terminal of its own, outside tmux: its screen as written, a key, and a wait for the next frame. */
function terminalView(r) {
  const child = spawn('script', ['-qec', `bash '${WATCH}' ${TRAIN}`, '/dev/null'], { env: r.env, stdio: ['pipe', 'pipe', 'ignore'] });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  const frames = () => out.split('q quit').length - 1;
  return {
    frames,
    screen: (from = 0) => out.slice(from),
    /** @param {string} key @returns {Promise<number>} where the frame the key asked for starts */
    key: async (key = ' ') => {
      const [n, from] = [frames(), out.length];
      child.stdin.write(key);
      await until(`a frame after ${JSON.stringify(key)}`, () => frames() > n);
      return from;
    },
    stop: () => child.kill('SIGKILL'),
  };
}

/** The view in a detached tmux session of its own; `startup` once node has answered the start's two questions. */
async function tmuxView(r, env = {}) {
  r.tmux(r.view, 'new-session', '-d', '-s', 'view', '-x', '160', '-y', '40', ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), `bash '${WATCH}' ${TRAIN}`);
  await until('the start', () => r.nodes().some((l) => l.includes('--view-name')));
  return () => r.tmux(r.view, 'capture-pane', '-p', '-t', 'view').stdout;
}

// protects: the view's age note going stale on time alone, with no write of the snapshot to tell it
test('#2259 the view lines say when time alone changes them: the stale mark, then each minute', () => {
  const at = Date.parse('2026-12-16T10:00:00.000Z');
  const now = (min) => new Date(at + min * 60_000);
  assert.equal(viewUntil({ at: new Date(at).toISOString() }, now(3)), (at + (SNAPSHOT_STALE_MIN + 1) * 60_000) / 1000);
  assert.equal(viewUntil({ at: new Date(at).toISOString() }, now(50.5)), (at + 51 * 60_000) / 1000);
  assert.equal(viewUntil({ at: 'garbage' }, now(0)), null);
  assert.equal(viewUntil(null, now(0)), null);
});

// protects: a view no one looks at still forking node and drawing frames every few seconds (10 % of the machine)
test('[2259-7fef7c] with no client attached the view runs no node and draws nothing, across its detached waits', { skip: NO_TMUX }, async () => {
  const r = rig({ at: iso(0), trains: [] });
  try {
    const screen = await tmuxView(r, { TRAIN_WATCH_IDLE_S: '1' });
    await sleep(800);
    const ran = r.nodes().length;
    await sleep(4_000);
    assert.deepEqual(r.nodes().slice(ran), [], 'no node while detached');
    assert.doesNotMatch(screen(), /q quit|train #/, 'nothing drawn');
    assert.match(r.tmux(r.view, 'show-hooks', '-t', 'view').stdout, /client-attached\[\d+\] run-shell/, 'its own session carries the wake');
  } finally {
    r.done();
  }
});

// protects: an attach left waiting for the detached wait's end, or lost when it comes before the wait begins
test('[2259-cf11ed] attaching draws a frame within 2 s, however soon after the detached wait begins', { skip: NO_TMUX }, async () => {
  for (const delay of [0, 150, 500]) {
    const r = rig({ at: iso(0), trains: [] });
    try {
      const screen = await tmuxView(r);
      await sleep(delay);
      assert.doesNotMatch(screen(), /q quit/, `${delay} ms: nothing drawn before the attach`);
      const t0 = Date.now();
      const client = spawn('script', ['-qec', `stty cols 160 rows 40; tmux -L ${r.view} attach -t view`, '/dev/null'], { env: r.env, stdio: ['pipe', 'ignore', 'ignore'] });
      try {
        await until(`${delay} ms: a frame`, () => /q quit/.test(screen()), 5_000);
        assert.ok(Date.now() - t0 < 2_000, `${delay} ms: drawn ${Date.now() - t0} ms after the attach`);
        assert.match(screen(), new RegExp(`train #${TRAIN}`));
      } finally {
        client.kill('SIGKILL');
      }
    } finally {
      r.done();
    }
  }
});

// protects: a frame that changed nothing still forking node to read the snapshot and lay out the screen again
test('[2259-66a860] with nothing changed a frame runs no node, and a new page still lays the frame out', { skip: NO_TTY }, async () => {
  const r = rig({ at: iso(0), trains: [] });
  const v = terminalView(r);
  try {
    await until('the status read', () => v.frames() > 0 && r.nodes().some((l) => l.includes('train-status-brief.mjs')));
    await sleep(1_500);
    await v.key();
    const ran = r.nodes().length;
    const from = await v.key();
    assert.deepEqual(r.nodes().slice(ran), [], 'the same frame again: no node');
    assert.match(v.screen(from), /\d\d:\d\d:\d\d/, 'its clock still moves');
    assert.doesNotMatch(v.screen(from), /@@:@@:@@/);
    await v.key('n');
    assert.ok(r.nodes().slice(ran).some((l) => l.includes('train-frame.mjs')), 'a new page is laid out');
  } finally {
    v.stop();
    r.done();
  }
});

// protects: an unchanged snapshot hiding its own age, a conductor's new output, a quiet that became an incident, or a conductor gone
test('#2259 with the snapshot unchanged, its age, the pane, the quiet and the conductor still reach the screen', { skip: NO_TMUX }, async () => {
  const STALE_IN = 3_000;
  const snap = { at: iso((SNAPSHOT_STALE_MIN + 1) * 60_000 - STALE_IN), trains: [], status: { machine: { conductors: [{ train: TRAIN, active_at: iso(1800_000 - STALE_IN) }] } } };
  const r = rig(snap);
  r.conductor('new-session', '-d', '-s', `train-${TRAIN}`, '-x', '120', '-y', '20', "sh -c 'echo conductor-says-one; exec cat'");
  const v = terminalView(r);
  try {
    await until('the first frame', () => /conductor-says-one/.test(v.screen()));
    assert.doesNotMatch(v.screen(), /the snapshot is \d+m old| incident /);
    await sleep(STALE_IN + 1_000);
    let from = await v.key();
    assert.match(v.screen(from), new RegExp(`the snapshot is ${SNAPSHOT_STALE_MIN + 1}m old`), 'the stale mark crossed on time alone');
    assert.match(v.screen(from), / incident /, 'thirty quiet minutes crossed on time alone');
    r.conductor('send-keys', '-t', `train-${TRAIN}`, 'conductor-says-two', 'Enter');
    await sleep(500);
    from = await v.key();
    assert.match(v.screen(from), /conductor-says-two/, "the pane's new output");
    r.conductor('kill-session', '-t', `train-${TRAIN}`);
    from = await v.key();
    assert.match(v.screen(from), /no conductor/, 'the conductor gone');
  } finally {
    v.stop();
    r.done();
  }
});

// protects: a conductor's output made while no one looked stamped with the reattach's time, hiding a stalled train as live
test('#2259 a change made while detached is not counted at the reattach, and one made after it is', { skip: NO_TMUX }, async () => {
  const QUIET_IN = 4_000;
  const r = rig({ at: iso(0), trains: [], status: { machine: { conductors: [{ train: TRAIN, active_at: iso(1800_000 - QUIET_IN) }] } } });
  r.conductor('new-session', '-d', '-s', `train-${TRAIN}`, '-x', '120', '-y', '20', "sh -c 'echo conductor-says-one; exec cat'");
  const attach = () => spawn('script', ['-qec', `stty cols 160 rows 40; tmux -L ${r.view} attach -t view`, '/dev/null'], { env: r.env, stdio: ['pipe', 'ignore', 'ignore'] });
  try {
    const screen = await tmuxView(r, { TRAIN_WATCH_IDLE_S: '1' });
    let client = attach();
    await until('the first frame', () => /conductor-says-one/.test(screen()), 5_000);
    assert.doesNotMatch(screen(), / incident /);
    client.kill('SIGKILL');
    await until('the detach', () => r.tmux(r.view, 'list-clients').stdout.trim() === '');
    r.conductor('send-keys', '-t', `train-${TRAIN}`, 'conductor-says-two', 'Enter');
    await sleep(QUIET_IN + 1_000);
    client = attach();
    try {
      await until('a frame after the reattach', () => /conductor-says-two/.test(screen()), 5_000);
      assert.match(screen(), / incident /, 'the quiet runs from the snapshot, not from the reattach');
      client.kill('SIGKILL');
      await until('the second detach', () => r.tmux(r.view, 'list-clients').stdout.trim() === '');
      const clock = () => /\d\d:\d\d:\d\d/.exec(screen())?.[0];
      const before = clock();
      await sleep(1_100);
      client = attach();
      await until('a frame after the second reattach', () => clock() !== before, 5_000);
      r.conductor('send-keys', '-t', `train-${TRAIN}`, 'conductor-says-three', 'Enter');
      await sleep(500);
      r.tmux(r.view, 'send-keys', '-t', 'view', ' ');
      await until('the new output', () => /conductor-says-three/.test(screen()), 5_000);
      assert.doesNotMatch(screen(), / incident /, 'output after a reattach with no change in the gap counts as a change');
    } finally {
      client.kill('SIGKILL');
    }
  } finally {
    r.done();
  }
});
