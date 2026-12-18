import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

import { systemRoot } from '../../lib/system-root.mjs';

const WATCH = path.join(systemRoot(), 'train/watch/train-watch');
const BRIEF = path.join(systemRoot(), 'train/watch/train-status-brief.mjs');
const ok = (cmd, args) => spawnSync(cmd, args).status === 0;
const NO_TTY = (process.platform !== 'linux' || !ok('script', ['--version'])) && 'no script(1) for a terminal';
const TRAIN = 4242;
const EVERY = 120_000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const quote = (s) => `'${s.replaceAll("'", "'\\''")}'`;

async function until(what, condition, ms = 8_000, pollMs = 50) {
  for (const end = performance.now() + ms; performance.now() < end; await sleep(pollMs)) {
    if (condition()) return;
  }
  assert.fail(`timed out waiting for ${what}`);
}

function snapshot(at, title = 'before-detach') {
  const train = {
    train: TRAIN, state: 'running', version: '0.5.99.1', heartbeat: null,
    cars: [{ car: 4243, place: 1, title, state: 'planned', pr: null, depends: [], events: [], moments: [], test_runs: [], review: null }],
    closeout: { state: 'none', issue: null, steps: null },
    ride: { closed_sub_issues: [] }, progress: null,
  };
  return {
    schema: 2, at, by: 'heartbeat', trains: [{ train: TRAIN, state: 'running' }],
    journal: { ok: true, read_at: at, error: null },
    status: {
      generated_at: at, trains: [train], waiting: [],
      sources: { journal: { ok: true, read_at: at, error: null } },
    },
  };
}

/** Real watcher, terminal, brief and writer; tmux supplies only terminal identity and viewer presence.
 * Hooks are unavailable, exercising the supported two-second attach polling fallback.
 */
function rig(at, attached) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'watch-2522-'));
  const bin = path.join(dir, 'bin');
  const state = path.join(dir, 'state');
  fs.mkdirSync(bin);
  fs.mkdirSync(state);
  const file = path.join(state, 'snapshot.json');
  const viewer = path.join(dir, 'viewer');
  const polls = path.join(dir, 'polls');
  const log = path.join(dir, 'node.log');
  const pidFile = path.join(dir, 'watch.pid');
  const write = (value) => fs.writeFileSync(file, JSON.stringify(value));
  write(snapshot(at));
  fs.writeFileSync(viewer, String(attached));
  fs.writeFileSync(path.join(bin, 'tmux'), `#!/bin/sh
printf '%s\\n' "$*" >> "$WATCH_TMUX_LOG"
case "$*" in
  *'#{pane_tty}'*) tty ;;
  *'#{session_attached}'*)
    v=$(cat "$WATCH_VIEWER")
    printf '%s\\n' "$v" >> "$WATCH_POLLS"
    printf '%s\\n' "$v"
    ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'node'), `#!/bin/sh
printf '%s\\n' "$*" >> "$WATCH_NODE_LOG"
# Keep the background read pending long enough to observe the very first frame.
case "$1" in */train-status-brief.mjs) sleep 0.5 ;; esac
exec ${quote(process.execPath)} "$@"
`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'free'), '#!/bin/sh\necho "Mem: 16000 4000"\n', { mode: 0o755 });
  // Even an overdue snapshot's writer cannot reach an account.
  for (const tool of ['gh', 'gcloud', 'bq', 'curl']) {
    fs.writeFileSync(path.join(bin, tool), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  }
  fs.writeFileSync(path.join(dir, 'loadavg'), '0.50 0.40 0.30 1/100 1\n');
  const env = {
    ...process.env, HOME: dir, PATH: `${bin}:${process.env.PATH}`,
    TRAIN_WATCH_STATE_DIR: state, TRAIN_WATCH_SOCKET: 'watch-2522-conductor',
    TRAIN_WATCH_LOADAVG: path.join(dir, 'loadavg'),
    TMUX: 'watch-2522-view,1,0', TMUX_PANE: '%1', TERM: 'xterm',
    WATCH_VIEWER: viewer, WATCH_POLLS: polls, WATCH_NODE_LOG: log, WATCH_PID: pidFile,
    WATCH_TMUX_LOG: path.join(dir, 'tmux.log'),
  };
  delete env.RT_DEPLOYMENT;
  delete env.NODE_TEST_CONTEXT;
  const lines = (f) => fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean) : [];
  let child;
  let out = '';
  let errors = '';
  const frames = () => out.split(' q quit').length - 1;
  return {
    env, state, file, write, read: () => JSON.parse(fs.readFileSync(file, 'utf8')),
    nodes: () => lines(log), polls: () => lines(polls),
    screen: () => out, frames,
    attach: (value) => fs.writeFileSync(viewer, String(value)),
    key: () => child.stdin.write(' '),
    start: async () => {
      child = spawn('script', ['-qec', `stty cols 180 rows 45; echo $$ > "$WATCH_PID"; exec bash ${quote(WATCH)} ${TRAIN}`, '/dev/null'], {
        env, stdio: ['pipe', 'pipe', 'pipe'],
      });
      child.stdout.on('data', (data) => { out += data; });
      child.stderr.on('data', (data) => { errors += data; });
      try {
        await until('the watcher checking viewer presence', () => {
          assert.equal(child.exitCode, null, `watcher exited: ${errors}\n${out}`);
          return lines(polls).length > 0;
        });
      } catch (error) {
        throw new Error(`${error.message}\ntmux calls: ${lines(env.WATCH_TMUX_LOG).join('\n')}\nnode calls: ${lines(log).join('\n')}\nterminal: ${out}\nstderr: ${errors}`, { cause: error });
      }
    },
    stop: async () => {
      if (fs.existsSync(pidFile)) {
        try { process.kill(Number(fs.readFileSync(pidFile, 'utf8')), 'SIGTERM'); } catch { /* already stopped */ }
      }
      if (child) {
        for (let i = 0; i < 40 && child.exitCode === null; i++) await sleep(50);
        if (child.exitCode === null) child.kill('SIGKILL');
      }
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

// protects: [2522-d3a6ed] the two-minute status writer stopping with the drawing while no viewer is attached
test('[2522-d3a6ed] detached: write an overdue snapshot, then write again after two minutes without drawing', { skip: NO_TTY, timeout: 160_000 }, async () => {
  const old = new Date(Date.now() - 3 * EVERY).toISOString();
  const r = rig(old, 0);
  try {
    // Positive control: this fixture really can be refreshed by the production brief and writer.
    const control = path.join(r.state, 'control');
    fs.mkdirSync(control);
    const controlFile = path.join(control, 'snapshot.json');
    fs.writeFileSync(controlFile, JSON.stringify(snapshot(old)));
    const read = spawnSync(process.execPath, [BRIEF, String(TRAIN), '--snapshot', controlFile], {
      env: r.env, encoding: 'utf8', timeout: 20_000,
    });
    assert.equal(read.status, 0, read.stderr);
    assert.equal(JSON.parse(fs.readFileSync(controlFile, 'utf8')).by, 'reader', 'the real writer works without a viewer');

    await r.start();
    assert.ok(r.polls().includes('0'), 'the view is detached');
    await until('the overdue snapshot to be written while detached', () => r.read().by === 'reader');
    assert.doesNotMatch(r.screen(), / q quit|train #4242/, 'no frame drawn for the detached write');
    const first = r.read().status.generated_at;
    // Let the background helper exit before counting the otherwise unchanged detached waits.
    await sleep(750);
    const ran = r.nodes();
    await sleep(2_500);
    assert.deepEqual(r.nodes(), ran, 'no node while nothing is due or changed');

    await until('the next scheduled detached write', () => r.read().status.generated_at !== first, EVERY + 10_000);
    const elapsed = Date.parse(r.read().status.generated_at) - Date.parse(first);
    assert.ok(elapsed >= EVERY && elapsed <= EVERY + 10_000, `writes should be two minutes apart; got ${elapsed} ms`);
    assert.doesNotMatch(r.screen(), / q quit|train #4242/, 'the scheduled write draws nothing either');
  } finally {
    await r.stop();
  }
});

// protects: [2522-a77ac4] reattaching draws the cached status from before detach while a fresh read runs behind it
test('[2522-a77ac4] the first reattached frame shows the current status', { skip: NO_TTY, timeout: 30_000 }, async () => {
  const r = rig(new Date().toISOString(), 1);
  try {
    await r.start();
    await until('the first frame', () => r.frames() > 0);
    await until('the populated status before detach', () => {
      if (r.screen().includes('before-detach')) return true;
      r.key();
      return false;
    }, 8_000, 250);

    r.attach(0);
    const polled = r.polls().length;
    r.key();
    await until('the watcher observing the detach', () => r.polls().slice(polled).includes('0'));
    const from = r.screen().length;
    const before = r.frames();
    r.write(snapshot(new Date().toISOString(), 'after-reattach'));
    r.attach(1);
    await until('the first frame after reattach', () => r.frames() > before);
    const first = r.screen().slice(from).split(' q quit')[0];
    assert.doesNotMatch(first, /before-detach/, 'the previous status must never flash on reattach');
    assert.match(first, /after-reattach/, 'the first frame must read the current snapshot before drawing');
  } finally {
    await r.stop();
  }
});
