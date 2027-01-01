import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { config, conductorCommand, filesOf, tick } from '../../train/dispatch.mjs';
import { recoveryOf, resumeArgs, RESUMED_STAGE } from '../../train/conductor-start.mjs';
import { bootIdOf } from '../../train/host-clock.mjs';
import { TEST_REAL_HOME } from '../../lib/settings.mjs';
import { loadSqlite } from '../../lib/sqlite.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const TRAIN = 708;
const SESSION = 'f7b50f12-b83c-4bd0-8d55-09d986d253cb';
const NO_REPO = { head: () => '0'.repeat(40), files: () => [], resolve: () => null, version: () => null };

// Every executable is a stand-in. In particular, tmux records its arguments without executing the Claude command.
const TOOL = String.raw`#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const dir = process.env.RESUME_2376_FIXTURE;
const name = path.basename(process.argv[1]);
const args = process.argv.slice(2);
const input = name === 'notify' || (name === 'gh' && args[1] === 'comment') ? fs.readFileSync(0, 'utf8') : null;
fs.appendFileSync(path.join(dir, 'calls.jsonl'), JSON.stringify({ name, args, input, profile: process.env.CLAUDE_CONFIG_DIR ?? null }) + '\n');
if (name === 'gh' && args[0] === 'issue' && args[1] === 'view') {
  fs.writeSync(1, JSON.stringify({ body: fs.readFileSync(path.join(dir, 'body'), 'utf8'), url: 'https://example.test/issues/${TRAIN}' }));
} else if (name === 'gh' && args[0] === 'issue' && args[1] === 'comment') {
  fs.writeSync(1, 'https://example.test/issues/${TRAIN}#issuecomment-1\n');
} else if (name === 'tmux') {
  const up = path.join(dir, 'up');
  if (args[2] === 'has-session') process.exit(fs.existsSync(up) ? 0 : 1);
  else if (args[2] === 'new-session') fs.writeFileSync(up, 'up');
  else if (args[2] === 'capture-pane') process.exit(1);
  else if (args[2] === 'list-sessions') {
    if (fs.existsSync(up)) fs.writeSync(1, 'train-${TRAIN}\n');
    else { fs.writeSync(2, 'no server running\n'); process.exit(1); }
  } else process.exit(1);
} else if (name === 'signal') {
  if (args[0] === '--json') {
    fs.writeSync(1, JSON.stringify({ outcome: 'idle', train: null, signal: 'idle', line: 'path busy: #${TRAIN} running' }) + '\n');
    process.exit(5);
  }
  fs.writeSync(1, 'path busy: #${TRAIN} running\n');
  process.exit(5);
} else if (name !== 'notify') {
  fs.writeSync(2, 'unexpected stand-in command\n');
  process.exit(1);
}
`;

/** A running train whose conductor died in this boot, already reported stale; its original recovery record stays. */
function machine({ state = 'running', alive = false } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-train-2376-'));
  const bin = path.join(home, 'bin');
  const checkout = path.join(home, 'original checkout');
  const originalProfile = path.join(home, 'original-profile');
  const stateDir = path.join(home, '.rational-trains');
  for (const dir of [bin, checkout, originalProfile, stateDir]) fs.mkdirSync(dir, { recursive: true });
  for (const name of ['gh', 'tmux', 'signal', 'gate', 'ps', 'git', 'claude', 'notify']) fs.writeFileSync(path.join(bin, name), TOOL, { mode: 0o755 });
  const env = {
    ...process.env, HOME: home, [TEST_REAL_HOME]: home, RESUME_2376_FIXTURE: home,
    RT_GCP_PROJECT: 'none', RT_QUALITY_OFF: '0',
    RT_CLAUDE_ACCESS: 'subscription',
    DISPATCH_CHECKOUT: checkout, DISPATCH_STATE_DIR: stateDir, DISPATCH_WORKTREE: path.join(home, 'absent-dispatcher'),
    DISPATCH_LOG: path.join(home, 'dispatcher.log'), DISPATCH_START_CHECK_MS: '0',
    DISPATCH_GH: path.join(bin, 'gh'), DISPATCH_TMUX: path.join(bin, 'tmux'),
    DISPATCH_SIGNAL: path.join(bin, 'signal'), DISPATCH_GATE: path.join(bin, 'gate'),
    DISPATCH_PS: path.join(bin, 'ps'), DISPATCH_GIT: path.join(bin, 'git'), DISPATCH_CLAUDE: path.join(bin, 'claude'),
    WATCHDOG_NOTIFY_CMD: path.join(bin, 'notify'), CLAUDE_CONFIG_DIR: originalProfile,
  };
  delete env.RT_DEPLOYMENT;
  delete env.RT_CLAUDE_ACCOUNTS;
  const c = config(env);
  const now = new Date();
  const startedAt = new Date(now.getTime() - 30 * 60_000).toISOString();
  const args = conductorCommand(c, TRAIN, '🟢', c.roles, null, null, null, SESSION);
  const recovery = recoveryOf(c, null, args, bootIdOf() ?? 'stand-in-boot');
  const held = { train: TRAIN, session: `train-${TRAIN}`, socket: c.socket, light: '🟢', startedAt, recovery, gone: new Date(now.getTime() - 10 * 60_000).toISOString() };
  fs.writeFileSync(filesOf(c).lock, JSON.stringify(held));
  fs.writeFileSync(path.join(home, 'body'), `**Short name:** Resume fixture\n**State:** ${state}\n`);
  if (alive) fs.writeFileSync(path.join(home, 'up'), 'up');
  // The account and CLI settings have changed since the start. Only the record's launch may be replayed.
  env.CLAUDE_CONFIG_DIR = path.join(home, 'different-profile');
  env.DISPATCH_CLAUDE = path.join(bin, 'different-claude');
  // Files also preserve the CLI's output on hosts that restrict Node's synchronous subprocess pipes.
  const run = (cmd, args, options = {}) => {
    const out = path.join(home, 'stdout');
    const err = path.join(home, 'stderr');
    const input = path.join(home, 'stdin');
    if (options.input != null) fs.writeFileSync(input, options.input);
    const fds = [options.input == null ? null : fs.openSync(input, 'r'), fs.openSync(out, 'w'), fs.openSync(err, 'w')];
    try {
      const r = spawnSync(cmd, args, { env: { ...env, ...options.env }, timeout: options.timeout ?? 30_000, stdio: [fds[0] ?? 'ignore', fds[1], fds[2]] });
      return { status: r.status, error: r.error, stdout: fs.readFileSync(out, 'utf8'), stderr: fs.readFileSync(err, 'utf8') };
    } finally {
      for (const fd of fds) if (fd != null) fs.closeSync(fd);
    }
  };
  const calls = () => fs.existsSync(path.join(home, 'calls.jsonl')) ? fs.readFileSync(path.join(home, 'calls.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
  return {
    home, env, c, now, held, recovery, calls,
    cli: (...args) => run('bash', [path.join(systemRoot(), 'train/dispatch.sh'), ...args]),
    run,
    launches: () => calls().filter((x) => x.name === 'tmux' && x.args[2] === 'new-session'),
    comments: () => calls().filter((x) => x.name === 'gh' && x.args[1] === 'comment'),
    done: () => fs.rmSync(home, { recursive: true, force: true }),
  };
}

test('[2376-c580cf] --resume-train replays a dead conductor in the same boot, with a resume prompt, issue comment and journal row', () => {
  const w = machine();
  try {
    const r = w.cli('--resume-train', String(TRAIN));
    assert.equal(r.error, undefined, 'the command completed');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(w.launches().length, 1, 'one conductor launched');
    const launch = w.launches()[0];
    assert.deepEqual(launch.args.slice(0, -1), resumeArgs(w.recovery, '').slice(0, -1), 'the original folder, CLI, session and options are replayed');
    assert.equal(launch.profile, w.recovery.inherited, 'the original profile is inherited');
    const words = launch.args.at(-1);
    assert.match(words, new RegExp(`#${TRAIN}`));
    assert.match(words, /resum/i);
    assert.match(words, /push|notice/i, 'the resume prompt addresses the start notification');
    assert.doesNotMatch(words, /^стартуй /, 'the start prompt is not replayed');
    assert.equal(w.comments().length, 1, 'the resume is recorded on the issue');
    assert.equal(w.comments()[0].args[2], String(TRAIN));
    assert.match(w.comments()[0].input, /resum/i);
    assert.ok(w.comments()[0].input.includes(SESSION), 'the comment names the resumed session');
    assert.equal(w.calls().some((x) => x.name === 'signal' && x.args.includes('--set-state')), false, 'no repeat of the start state transition');
    assert.equal(w.calls().some((x) => x.name === 'git'), false, 'no checkout or branch moved');
    const kept = JSON.parse(fs.readFileSync(filesOf(w.c).lock, 'utf8'));
    assert.deepEqual([kept.train, kept.startedAt, kept.recovery], [TRAIN, w.held.startedAt, w.recovery], 'the running train keeps its original start and recovery record');
    const journal = path.join(w.c.beatDir, 'journal.db');
    assert.ok(fs.existsSync(journal), 'the local journal was written');
    const db = new (loadSqlite().DatabaseSync)(journal, { readOnly: true });
    try {
      const rows = db.prepare('SELECT train_issue, stage, source, detail FROM train_events WHERE train_issue = ? AND stage = ?').all(TRAIN, RESUMED_STAGE);
      assert.equal(rows.length, 1, 'one conductor_resumed row');
      assert.equal(rows[0].source, 'dispatcher');
      assert.ok(rows[0].detail.includes(SESSION), 'the row names the resumed session');
    } finally {
      db.close();
    }
    const again = w.cli('--resume-train', String(TRAIN));
    assert.equal(again.status, 1, again.stdout + again.stderr);
    assert.equal(w.launches().length, 1, 'another command cannot double the conductor');
  } finally {
    w.done();
  }
});

for (const state of ['draft', 'ready', 'arrived']) {
  test(`[2376-7a5d37] --resume-train refuses the ${state} state with that state as the reason`, () => {
    const w = machine({ state });
    try {
      const before = fs.readFileSync(filesOf(w.c).lock, 'utf8');
      const r = w.cli('--resume-train', String(TRAIN));
      assert.equal(r.status, 1, r.stdout + r.stderr);
      assert.match(r.stdout + r.stderr, new RegExp(`\\b${state}\\b`));
      assert.match(r.stdout + r.stderr, /running/);
      assert.equal(w.launches().length, 0);
      assert.equal(w.comments().length, 0);
      assert.equal(fs.readFileSync(filesOf(w.c).lock, 'utf8'), before);
    } finally {
      w.done();
    }
  });
}

test('[2376-7a5d37] --resume-train refuses an alive conductor with its liveness as the reason', () => {
  const w = machine({ alive: true });
  try {
    const before = fs.readFileSync(filesOf(w.c).lock, 'utf8');
    const r = w.cli('--resume-train', String(TRAIN));
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout + r.stderr, /alive|already (?:open|running)|still (?:up|running)/i);
    assert.equal(w.launches().length, 0);
    assert.equal(w.comments().length, 0);
    assert.equal(fs.readFileSync(filesOf(w.c).lock, 'utf8'), before);
  } finally {
    w.done();
  }
});

test('[2376-ef9090] --start on a running train with a dead conductor names --resume-train', () => {
  const w = machine();
  try {
    const r = w.cli('--start', String(TRAIN));
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.ok((r.stdout + r.stderr).includes(`--resume-train ${TRAIN}`), r.stdout + r.stderr);
    assert.equal(w.launches().length, 0);
  } finally {
    w.done();
  }
});

test('[2376-ef9090] the stale-lock comment names --resume-train and the tick leaves recovery to that command', () => {
  const w = machine();
  try {
    const line = tick({ c: w.c, run: w.run, notify: () => true, sleep: () => {}, now: w.now, boot: w.recovery.boot, repo: () => NO_REPO, stateOf: () => 'running' });
    assert.match(line, /STALE lock #708/);
    assert.equal(w.launches().length, 0, 'a conductor lost in this boot is not restarted by a tick');
    const stale = w.comments().find((x) => /lock is stale/.test(x.input));
    assert.ok(stale, 'the stale lock was reported on the issue');
    assert.ok(stale.input.includes(`--resume-train ${TRAIN}`), stale.input);
  } finally {
    w.done();
  }
});
