import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { doorbellTrain, processArgs, processesUnder } from '../../lib/processes.mjs';
import { install, leftBehind } from '../../train/dispatch-cron.mjs';
import { runner } from '../../lib/command-result.mjs';
import { OLD_MACHINE_NAMES } from '../../lib/settings.mjs';
import { systemPrefix } from '../../lib/system-root.mjs';

const D = OLD_MACHINE_NAMES.dispatcher;
const OLD = `/srv/${D}`;
const NEW = '/srv/rt-dispatcher';
const lister = (cwds, args) => ({ cwds: () => cwds, args: () => (args ? new Map(args) : null), self: 1 });

// protects: #679 a process is in the old worktree by its working directory, or by a path argument read against it
test('processesUnder finds a process by its cwd, an absolute or relative argument, never a sibling folder', () => {
  const cwds = [
    { pid: 10, cwd: OLD },
    { pid: 11, cwd: '/home/a' },
    { pid: 12, cwd: '/srv' },
    { pid: 13, cwd: '/home/a' },
    { pid: 14, cwd: `/srv/${D}-acme` },
    { pid: 1, cwd: OLD },
  ];
  const args = [
    [10, 'node train/dispatch.mjs --doorbell 120'],
    [11, `node --log=${OLD}/x.log dash.mjs`],
    [12, `node ${D}/train/watch/train-watch 120`],
    [13, `node /srv/${D}-acme/dash.mjs`],
    [14, 'node dash.mjs'],
    [1, 'node self.mjs'],
  ];
  assert.deepEqual(
    processesUnder(OLD, lister(cwds, args)).map((p) => p.pid),
    [10, 11, 12],
  );
});

// protects: #679 an unreadable process list is "not known", never "nothing runs"
test('processesUnder is null when the cwds or ps could not be read, and processArgs reads ps', () => {
  assert.equal(processesUnder(OLD, lister(null, [[10, 'x']])), null);
  assert.equal(processesUnder(OLD, lister([{ pid: 10, cwd: OLD }], null)), null);
  assert.equal(processesUnder(OLD, { cwds: () => { throw new Error('no ps'); }, args: () => new Map() }), null);
  assert.equal(processArgs({ platform: 'darwin', ps: () => ({ status: 1, stdout: '' }) }), null);
  assert.deepEqual([...processArgs({ platform: 'darwin', ps: () => ({ status: 0, stdout: '  7 node a.mjs --x\n 8 sh\n' }) })], [[7, 'node a.mjs --x'], [8, 'sh']]);
  assert.equal(processArgs({ platform: 'linux', proc: path.join(os.tmpdir(), 'rt-727-no-proc') }), null);
  assert.equal(doorbellTrain('/bin/bash /srv/x/train/dispatch.sh --doorbell 120'), 120);
  assert.equal(doorbellTrain('node dispatch.mjs --tick'), null);
});

// protects: #727 a path argument with spaces still names the old worktree, on Linux's exact argv and on ps's flat line
test('processesUnder finds a process whose path argument has spaces, and Linux argv is read whole from /proc', () => {
  const OLD_SPACED = `/home/alice/Work Projects/${D}`;
  const cwds = [{ pid: 20, cwd: '/home/alice/product' }, { pid: 21, cwd: '/home/alice' }, { pid: 22, cwd: '/home/alice/product' }];
  const flat = [[20, `node ${OLD_SPACED}/train/dispatch.mjs --doorbell 120`], [22, `node /home/alice/Work Projects/${D}-acme/x.mjs`]];
  assert.deepEqual(processesUnder(OLD_SPACED, lister(cwds, flat)).map((p) => p.pid), [20]);
  const argv = [[20, ['node', `${OLD_SPACED}/train/dispatch.mjs`, '--doorbell', '120']], [21, ['node', `Work Projects/${D}/dash.mjs`]]];
  assert.deepEqual(processesUnder(OLD_SPACED, lister(cwds, argv)).map((p) => [p.pid, p.args]), [[20, `node ${OLD_SPACED}/train/dispatch.mjs --doorbell 120`], [21, `node Work Projects/${D}/dash.mjs`]]);
  const proc = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-727-proc-'));
  try {
    fs.mkdirSync(path.join(proc, '7'));
    fs.writeFileSync(path.join(proc, '7', 'cmdline'), `node\0${OLD_SPACED}/x.mjs\0`);
    assert.deepEqual([...processArgs({ platform: 'linux', proc })], [[7, ['node', `${OLD_SPACED}/x.mjs`]]]);
  } finally {
    fs.rmSync(proc, { recursive: true, force: true });
  }
});

// protects: #727 a conductor whose prompt quotes the doorbell command is never named as its doorbell, nor offered a kill
test('doorbellTrain reads the process own program only, never a doorbell command quoted in a conductor prompt', () => {
  assert.equal(doorbellTrain(`node /home/alice/Work Projects/${D}/train/dispatch.mjs --doorbell 120`), 120);
  assert.equal(doorbellTrain(`bash /srv/${D}/train/dispatch.sh --doorbell 7`), 7);
  for (const conductor of [
    `claude --model claude-opus-5-5 --permission-mode auto You conduct train #120. Arm the doorbell: /srv/${D}/train/dispatch.sh --doorbell 120`,
    `node /usr/lib/claude/cli.js --effort high run /srv/${D}/train/dispatch.sh --doorbell 120`,
    `bash -lc 'DISPATCH_STATE_DIR=/s /srv/${D}/train/dispatch.sh --doorbell 120'`,
  ]) assert.equal(doorbellTrain(conductor), null, conductor);
  const lines = leftBehind(OLD, NEW, { processes: () => [{ pid: 60, args: `claude --model claude-opus-5-5 run /srv/${D}/train/dispatch.sh --doorbell 120` }], stateOf: () => 'arrived' });
  assert.ok(!lines.some((l) => /kill 60/.test(l)), lines.join('\n'));
});

// protects: #679 the old worktree's live processes are named, an arrived train's doorbell with its stop command
test('leftBehind names the live processes, offers kill only for an arrived doorbell, and says the watch path moved', () => {
  const live = [
    { pid: 40, args: 'node train/dispatch.mjs --doorbell 120' },
    { pid: 41, args: 'node train/dispatch.mjs --doorbell 130' },
    { pid: 42, args: 'node dash.mjs' },
  ];
  const lines = leftBehind(OLD, NEW, { processes: () => live, stateOf: (n) => (n === 120 ? 'arrived' : 'running') });
  assert.match(lines[0], new RegExp(`watch command's path changed: ${NEW}/${systemPrefix()}train/watch/train-watch <train>, no longer ${OLD}/`));
  assert.ok(lines.includes('   40 node train/dispatch.mjs --doorbell 120: #120 is arrived, its doorbell rings for nothing; stop it: kill 40'), lines.join('\n'));
  assert.ok(lines.includes("   41 node train/dispatch.mjs --doorbell 130: #130's doorbell, its train is running; stop it once #130 arrives: kill 41"), lines.join('\n'));
  assert.ok(lines.includes('   42 node dash.mjs'), lines.join('\n'));
  assert.match(leftBehind(OLD, NEW, { processes: () => null }).at(-1), /is not known .*look before removing it/);
  assert.equal(leftBehind(OLD, NEW, { processes: () => [] }).at(-1), `== no process runs in ${OLD}`);
});

// protects: #679 --install that moves the worktree says what runs in the old one, and stops nothing
test('install to a new worktree name lists the old worktree’s processes before its remove command', { skip: os.platform() !== 'linux' && 'linux crontab path' }, () => {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-679-'));
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const [origin, repo, was, wt, home] = ['origin.git', 'repo', D, 'rt-dispatcher', 'home'].map((n) => path.join(top, n));
  try {
    execFileSync('git', ['init', '-q', '--bare', origin]);
    fs.mkdirSync(path.join(repo, systemPrefix(), 'train'), { recursive: true });
    fs.writeFileSync(path.join(repo, systemPrefix(), 'train', 'dispatch.sh'), '#!/bin/sh\n');
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'base');
    git(repo, 'remote', 'add', 'origin', origin);
    git(repo, 'push', '-q', 'origin', 'main');
    git(repo, 'worktree', 'add', '-q', '--detach', was, 'origin/main');
    const c = { repo, worktree: was, newWorktree: wt, home, stateDir: path.join(home, 'state'), crontab: 'stub-crontab', deployment: null, cronLog: path.join(home, 'cron.log'), log: path.join(home, 'd.log') };
    const run = (cmd, args, o) => (cmd === c.crontab ? { status: 0, stdout: '', stderr: '', error: null } : runner(cmd, args, o));
    const out = install(c, run, { processes: (dir) => (dir === was ? [{ pid: 50, args: 'node train/dispatch.mjs --doorbell 120' }] : null), stateOf: () => 'arrived' });
    assert.match(out, /50 node train\/dispatch\.mjs --doorbell 120: #120 is arrived, .*kill 50\n== left as it was: .* once nothing runs in it: git -C /);
    assert.ok(fs.existsSync(was), 'the old worktree is left');
  } finally {
    fs.rmSync(top, { recursive: true, force: true });
  }
});
