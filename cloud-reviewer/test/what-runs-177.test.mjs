import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { main, NOT_KNOWN, whatRuns } from '../../lib/files.mjs';
import { cronLine, dispatcherStep, install } from '../../train/dispatch-cron.mjs';
import { runner } from '../../lib/command-result.mjs';
import { systemPrefix } from '../../lib/system-root.mjs';
import { OLD_MACHINE_NAMES } from '../../lib/settings.mjs';

const NO_FLOCK = spawnSync('flock', ['-V']).error ? 'no flock here' : false;
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const put = (file, text = '') => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const free = (file) => spawnSync('flock', ['-n', file, 'true']).status === 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function hold(file) {
  put(file);
  const holder = spawn('flock', [file, 'sleep', '20'], { stdio: 'ignore', detached: true });
  for (let i = 0; i < 100 && free(file); i++) await sleep(50);
  return async () => {
    process.kill(-(/** @type {number} */ (holder.pid)), 'SIGKILL');
    for (let i = 0; i < 100 && !free(file); i++) await sleep(50);
  };
}

const machine = () => {
  const home = tmp('rt-177-');
  const root = path.join(home, '.rational-trains');
  const acme = path.join(root, 'deployments', 'acme');
  for (const dir of [root, acme]) put(path.join(dir, 'dispatch-tick.lock'));
  put(path.join(root, 'release.lock'));
  return { home, root, acme };
};

test('each lock held in turn gives its own reason, and nothing held gives none', { skip: NO_FLOCK }, async () => {
  const { home, root } = machine();
  assert.deepEqual(whatRuns({ home, deployment: null }), []);
  assert.equal(main(['--what-runs'], home), 0);

  const tick = path.join(root, 'dispatch-tick.lock');
  let letGo = await hold(tick);
  try {
    assert.deepEqual(whatRuns({ home, deployment: null }), [`a dispatcher's tick runs: it holds ${tick}`]);
  } finally {
    await letGo();
  }

  const train = path.join(root, 'dispatch-lock.json');
  put(train, JSON.stringify({ train: 708, startedAt: '2026-11-03T10:00:00Z' }));
  assert.deepEqual(whatRuns({ home, deployment: null }), [`train #708 runs, since 2026-11-03T10:00:00Z (${train}; dispatch.sh --status shows whether it is stale)`]);
  fs.rmSync(train);

  const release = path.join(root, 'release.lock');
  letGo = await hold(release);
  try {
    assert.deepEqual(whatRuns({ home, deployment: null }), [`a release runs: it holds ${release}`]);
    assert.equal(main(['--what-runs'], home), 1, "the release is every deployment's");
  } finally {
    await letGo();
  }
  assert.deepEqual(whatRuns({ home, deployment: null }), []);
  assert.equal(free(tick) && free(release), true, 'the probe lets each lock go');
});

test('a named deployment reads its own tick and train locks, and the machine’s release lock', { skip: NO_FLOCK }, async () => {
  const { home, root, acme } = machine();
  put(path.join(root, 'dispatch-lock.json'), '{"train":708}');
  let letGo = await hold(path.join(root, 'dispatch-tick.lock'));
  try {
    assert.deepEqual(whatRuns({ home, deployment: 'acme' }), [], "the first deployment's tick and train are not acme's");
  } finally {
    await letGo();
  }
  put(path.join(acme, 'dispatch-lock.json'), 'not json');
  letGo = await hold(path.join(acme, 'dispatch-tick.lock'));
  try {
    assert.deepEqual(whatRuns({ home, deployment: 'acme' }), [
      `a dispatcher's tick runs: it holds ${path.join(acme, 'dispatch-tick.lock')}`,
      `train #? runs, since an unknown time (${path.join(acme, 'dispatch-lock.json')}; dispatch.sh --status shows whether it is stale)`,
    ]);
  } finally {
    await letGo();
  }
  fs.rmSync(path.join(acme, 'dispatch-lock.json'));
  letGo = await hold(path.join(root, 'release.lock'));
  try {
    assert.deepEqual(whatRuns({ home, deployment: 'acme' }), [`a release runs: it holds ${path.join(root, 'release.lock')}`]);
  } finally {
    await letGo();
  }
});

test('DISPATCH_STATE_DIR moves the tick and train locks, as dispatch.sh reads it, and never the release lock', { skip: NO_FLOCK }, async () => {
  const { home, root } = machine();
  const moved = tmp('rt-177-state-');
  const env = { DISPATCH_STATE_DIR: moved };
  put(path.join(root, 'dispatch-lock.json'), '{"train":708}');
  put(path.join(moved, 'dispatch-lock.json'), '{"train":12,"startedAt":"t"}');
  const letGo = await hold(path.join(moved, 'dispatch-tick.lock'));
  try {
    assert.deepEqual(whatRuns({ home, env, deployment: null }), [
      `a dispatcher's tick runs: it holds ${path.join(moved, 'dispatch-tick.lock')}`,
      `train #12 runs, since t (${path.join(moved, 'dispatch-lock.json')}; dispatch.sh --status shows whether it is stale)`,
    ]);
  } finally {
    await letGo();
  }
  const release = await hold(path.join(root, 'release.lock'));
  try {
    assert.match(whatRuns({ home, env, deployment: null }).at(-1), /^a release runs: it holds .*\.rational-trains\/release\.lock$/);
  } finally {
    await release();
  }
});

test('a flock that cannot run is not known, and refuses', () => {
  const { home, root } = machine();
  put(path.join(root, 'dispatch-lock.json'), '{"train":9,"startedAt":"t"}');
  const PATH = process.env.PATH;
  process.env.PATH = tmp('rt-177-bin-');
  try {
    assert.deepEqual(whatRuns({ home, deployment: null }), [`train #9 runs, since t (${path.join(root, 'dispatch-lock.json')}; dispatch.sh --status shows whether it is stale)`, NOT_KNOWN]);
    fs.rmSync(path.join(root, 'dispatch-lock.json'));
    assert.deepEqual(whatRuns({ home, deployment: null }), [NOT_KNOWN]);
    assert.equal(main(['--what-runs'], home), 1);
  } finally {
    process.env.PATH = PATH;
  }
  assert.equal(fs.existsSync(path.join(home, '.gstack')), false, 'nothing made in the old root');
});

/** `controller`: its commits carry train/activate.mjs, as every release from #933 on. */
function scratch({ controller = false } = {}) {
  const top = tmp('rt-177-repo-');
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const [origin, repo, wt, home] = ['origin.git', 'repo', OLD_MACHINE_NAMES.dispatcher, 'home'].map((n) => path.join(top, n));
  execFileSync('git', ['init', '-q', '--bare', origin]);
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  for (const file of controller ? ['train/dispatch.sh', 'train/activate.mjs', 'lib/system-root.mjs'] : ['train/dispatch.sh']) put(path.join(repo, systemPrefix(), file), '#!/bin/sh\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'base');
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'push', '-q', 'origin', 'main');
  git(repo, 'fetch', '-q', 'origin');
  git(repo, 'worktree', 'add', '-q', '--detach', wt, 'origin/main');
  put(path.join(repo, 'later.txt'), 'later\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'later');
  git(repo, 'push', '-q', 'origin', 'main');
  const c = { repo, home, env: { HOME: home }, worktree: wt, stateDir: path.join(home, '.rational-trains'), crontab: 'stub-crontab', deployment: null, cronLog: path.join(home, 'cron.log'), log: path.join(home, 'dispatcher.log') };
  const s = { crontab: '', writes: 0 };
  const run = (cmd, args, o) => {
    if (cmd !== c.crontab) return runner(cmd, args, o);
    if (args[0] === '-') [s.writes, s.crontab] = [s.writes + 1, o.input];
    return { status: 0, stdout: s.crontab, stderr: '', error: null };
  };
  return { c, run, s, wt, git, lock: path.join(c.stateDir, 'dispatch-tick.lock'), head: () => git(wt, 'rev-parse', 'HEAD'), main: () => git(repo, 'rev-parse', 'main') };
}

test('dispatcherStep moves a detached, clean worktree to the new origin/main, and only reads the crontab', { skip: NO_FLOCK }, () => {
  const w = scratch();
  w.s.crontab = `4-59/20 * * * * /old/${OLD_MACHINE_NAMES.dispatcher}/train/dispatch.sh --tick  # #706 train dispatcher\n`;
  const before = w.head();
  const r = dispatcherStep(w.c, w.run);
  assert.equal(w.head(), w.main());
  assert.equal(r.moved, true);
  assert.match(r.lines[0], new RegExp(`^the dispatcher's worktree is there: .*, moved from ${before.slice(0, 7)}`));
  assert.match(r.lines[1], /^the crontab line does not run .* --install replaces the line in place/);
  assert.equal(w.s.writes, 0, 'the crontab is never written');
  assert.ok(free(path.join(w.c.stateDir, 'dispatch-tick.lock')), 'the lock is let go');

  w.s.crontab = `${cronLine(w.c)}\n`;
  assert.deepEqual(dispatcherStep(w.c, w.run), { moved: false, lines: [`the dispatcher's worktree is there: ${w.wt}, at origin/main (${w.head().slice(0, 7)})`], activation: null });
});

test('dispatcherStep leaves the worktree alone while a tick holds the lock, and says so', { skip: NO_FLOCK }, async () => {
  const w = scratch();
  const before = w.head();
  const letGo = await hold(path.join(w.c.stateDir, 'dispatch-tick.lock'));
  try {
    assert.deepEqual(dispatcherStep(w.c, w.run), { moved: false, lines: ['a tick runs: it moves its worktree to origin/main itself'], activation: null });
    assert.equal(w.head(), before);
  } finally {
    await letGo();
  }
});

test("dispatcherStep refuses a worktree with local changes with install()'s message, and lets the lock go", { skip: NO_FLOCK }, () => {
  const w = scratch();
  put(path.join(w.wt, 'stray.txt'), 'x');
  const message = `${w.wt} has local changes, or its status could not be read (git -C ${w.wt} status): a tick refuses it too; nothing was changed`;
  assert.throws(() => dispatcherStep(w.c, w.run), (e) => e.message === message);
  assert.throws(() => install(w.c, w.run), (e) => e.message === message);
  assert.ok(free(path.join(w.c.stateDir, 'dispatch-tick.lock')));

  const none = { ...w.c, worktree: path.join(w.wt, 'gone') };
  assert.deepEqual(dispatcherStep(none, w.run), { moved: false, lines: [`no dispatcher worktree here (${systemPrefix()}train/dispatch.sh --install makes it): nothing moved`], activation: null });
});

// protects: a refused checkout of a worktree from before the controller reported as a crash instead of its reason
test('dispatcherStep on a worktree from before the controller names a refused checkout, and lets the lock go', { skip: NO_FLOCK }, () => {
  const w = scratch();
  const refusing = (cmd, args, o) => (args.includes('checkout') ? { status: 1, stdout: '', stderr: 'error: a stand-in refusal\n', error: null } : w.run(cmd, args, o));
  assert.throws(() => dispatcherStep(w.c, refusing), (e) => e.message === `${w.wt} did not move to origin/main (error: a stand-in refusal)`);
  assert.ok(free(w.lock));
});

/** The controller's result as #933 returns it, `move` checking the worktree out at origin/main first. */
const ended = (state, { move = false, version = '0.9.0' } = {}) => (o) => {
  if (move) execFileSync('git', ['-C', o.env.DISPATCH_WORKTREE, 'checkout', '-q', '--detach', 'origin/main']);
  const code = state === 'failed' ? 1 : state === 'busy' ? 3 : 0;
  return { code, state, caller: o.caller, version, did: [], left: [], lines: [`activation: ${state === 'failed' ? 'FAILED at the smoke (a stand-in); 0.8.0 (0badc0de) stays installed' : state}`] };
};
const pendingIn = (w, version = '0.9.0') => (put(path.join(w.c.stateDir, 'pending-names.json'), JSON.stringify({ version, names: [], was: [] })), path.join(w.c.stateDir, 'pending-names.json'));
const REMOVED = "the worktree's copy is on 0.9.0: the names its update recorded are its own now (pending-names.json removed)";

// protects: an update's wrapper holding the tick lock the controller then cannot take, or reading movement from the worktree, not the result
test('#934 dispatcherStep hands a worktree that carries the controller to it, holding no lock, and reads moved and the pending names from its result', { skip: NO_FLOCK }, () => {
  const w = scratch({ controller: true });
  w.s.crontab = `${cronLine(w.c)}\n`;
  const seen = [];
  const pending = pendingIn(w);
  const activated = (o) => {
    seen.push([o.caller, o.env.DISPATCH_WORKTREE, o.home, free(w.lock)]);
    fs.rmSync(pending);
    return ended('activated', { move: true })(o);
  };
  assert.deepEqual(dispatcherStep(w.c, w.run, { activate: activated }), { moved: true, lines: ['activation: activated', REMOVED], activation: ended('activated')({ caller: 'update' }) });
  assert.deepEqual(seen, [['update', w.wt, w.c.home, true]], 'the controller takes the tick lock itself, once');
  assert.equal(w.head(), w.main());

  pendingIn(w);
  assert.deepEqual(dispatcherStep(w.c, w.run, { activate: ended('current') }).lines, ['activation: current', REMOVED]);
  assert.equal(fs.existsSync(pending), false, 'current: the names of the release it is on cleared here');
  pendingIn(w, '0.9.1');
  for (const state of ['failed', 'busy']) {
    const r = dispatcherStep(w.c, w.run, { activate: ended(state) });
    assert.deepEqual([r.moved, r.lines.length, r.activation.state], [false, 1, state]);
  }
  assert.equal(JSON.parse(fs.readFileSync(pending, 'utf8')).version, '0.9.1', 'a newer release keeps its names, and a failure clears none');
  assert.throws(() => dispatcherStep({ ...w.c, worktree: path.join(w.wt, '..', 'repo') }, w.run, { activate: () => assert.fail('a branch is refused first') }), /is on a branch/);
});

// protects: a failed candidate that rewrites the schedule, keeps a half-made worktree, or moves the old name's
test("#934 --install against a failed candidate: a reinstall keeps its worktree and the schedule, a new name's worktree goes again", { skip: (NO_FLOCK || os.platform() !== 'linux') && 'linux crontab path, flock' }, () => {
  const w = scratch({ controller: true });
  const before = w.head();
  assert.throws(() => install(w.c, w.run, { activate: ended('failed') }), (e) => e.message === `== the dispatcher's worktree is there: ${w.wt}\n   activation: FAILED at the smoke (a stand-in); 0.8.0 (0badc0de) stays installed\n== nothing installed: the schedule is as it was`);
  assert.deepEqual([w.head(), w.s.writes, free(w.lock)], [before, 0, true]);

  const neu = path.join(path.dirname(w.wt), 'rt-dispatcher');
  const c = { ...w.c, newWorktree: neu };
  const seen = [];
  const failed = (o) => (seen.push([o.caller, o.inTick, o.env.DISPATCH_WORKTREE, w.git(neu, 'rev-parse', 'HEAD'), free(w.lock)]), ended('failed')(o));
  for (const activate of [failed, ended('busy')]) assert.throws(() => install(c, w.run, { activate }), (e) => e.message.endsWith(`== nothing installed, and ${neu} removed again: the schedule is as it was`));
  assert.deepEqual(seen, [['install', true, neu, before, false]], 'made at the release the old name runs, under the tick lock');
  assert.deepEqual([fs.existsSync(neu), w.git(w.c.repo, 'worktree', 'list').includes(neu), w.head(), w.s.writes], [false, false, before, 0]);
});

// protects: --install publishing a new name's worktree at the fetched main before the controller validated it
test("#934 --install makes a new name's worktree at the release that runs, activates it, then writes the line; a held tick lock makes nothing", { skip: (NO_FLOCK || os.platform() !== 'linux') && 'linux crontab path, flock' }, async () => {
  const w = scratch({ controller: true });
  const neu = path.join(path.dirname(w.wt), 'rt-dispatcher');
  const c = Object.defineProperty({ ...w.c, newWorktree: neu }, 'worktree', { get: () => (fs.existsSync(neu) ? neu : w.wt) });
  const letGo = await hold(w.lock);
  try {
    assert.throws(() => install(c, w.run, { activate: () => assert.fail('never reached') }), new RegExp(`^Error: a dispatcher's tick runs: it holds ${w.lock}; run --install again once it ends: nothing was changed$`));
    assert.equal(fs.existsSync(neu), false);
  } finally {
    await letGo();
  }
  const out = install(c, w.run, { activate: ended('activated', { move: true }), processes: () => [] });
  assert.ok(out.startsWith(`== made the dispatcher's worktree ${neu} at ${w.head().slice(0, 7)}, the release that runs now\n   activation: activated\n== added to the crontab:\n${cronLine(c)}\n`), out);
  assert.match(out, new RegExp(`== left as it was: the worktree under its old name, .*${OLD_MACHINE_NAMES.dispatcher}, which the schedule no longer runs`));
  assert.deepEqual([w.git(neu, 'rev-parse', 'HEAD'), w.s.writes, w.s.crontab], [w.main(), 1, `${cronLine(c)}\n`]);
  assert.ok(cronLine(c).includes(neu));
});
