// protects: [2092-26c418] [2092-67b6cc] the merged dispatcher-removal regression in car #2092
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { systemPrefix } from '../../lib/system-root.mjs';
import { due } from '../../lib/update-migrations.mjs';
import { runner } from '../../lib/command-result.mjs';
import { install, uninstall } from '../../train/dispatch-cron.mjs';
import { MACHINE } from '../../train/update-migrate.mjs';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-lock-2092-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'primary');
  const wt = path.join(dir, 'rt-dispatcher-shop');
  const origin = path.join(dir, 'origin.git');
  const home = path.join(dir, 'home');
  const git = (...args) => {
    const r = runner('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', '-c', 'commit.gpgsign=false', ...args]);
    assert.equal(r.status, 0, r.stderr || r.error || args.join(' '));
    return r.stdout.trim();
  };
  git('init', '-q', '--bare', origin);
  git('init', '-q', '-b', 'main', repo);
  fs.mkdirSync(path.join(repo, systemPrefix(), 'train'), { recursive: true });
  fs.writeFileSync(path.join(repo, systemPrefix(), 'train/dispatch.sh'), '#!/bin/sh\n');
  git('-C', repo, 'add', '-A');
  git('-C', repo, 'commit', '-qm', 'fixture');
  git('-C', repo, 'remote', 'add', 'origin', origin);
  git('-C', repo, 'push', '-q', 'origin', 'main');
  const c = { repo, worktree: wt, home, deployment: 'shop', stateDir: path.join(home, 'state'), crontab: 'fixture-crontab', cronLog: path.join(home, 'cron.log'), log: path.join(home, 'dispatch.log') };
  let schedule = '0 5 * * * echo unrelated\n';
  let writes = 0;
  const run = (cmd, args, opts) => {
    if (cmd !== c.crontab) return runner(cmd, args, opts);
    if (args[0] === '-') { schedule = opts.input; writes += 1; }
    return { status: 0, stdout: args[0] === '-l' ? schedule : '', stderr: '', error: null };
  };
  const lock = () => {
    const block = git('-C', repo, 'worktree', 'list', '--porcelain').split('\n\n').find((b) => b.startsWith(`worktree ${wt}\n`));
    return block?.split('\n').find((line) => /^locked(?: |$)/.test(line)) ?? null;
  };
  return { c, wt, repo, git, run, lock, schedule: () => schedule, writes: () => writes };
}

test('[2092-26c418] installing a fixture dispatcher locks its worktree with its purpose, and a second install preserves it', { skip: os.platform() !== 'linux' && 'Linux crontab fixture' }, (t) => {
  const f = fixture(t);
  const out = install(f.c, f.run);
  assert.ok(fs.existsSync(path.join(f.wt, systemPrefix(), 'train/dispatch.sh')));
  const lock = f.lock();
  assert.ok(lock, 'the installed dispatcher is locked against git worktree remove');
  assert.match(lock, /dispatcher.*shop|shop.*dispatcher/);
  assert.match(lock, /schedule runs from here/);
  assert.match(lock, /dispatch\.sh --uninstall/);
  assert.match(out, /locked/);
  const before = f.schedule();
  install(f.c, f.run);
  assert.equal(f.lock(), lock);
  assert.equal(f.schedule(), before);
  assert.equal(f.writes(), 1, 'a second install does not rewrite the schedule');
  const removed = runner('git', ['-C', f.repo, 'worktree', 'remove', f.wt]);
  assert.notEqual(removed.status, 0, 'git refuses removal without an explicit unlock');
  assert.ok(fs.existsSync(f.wt));
});

test('[2092-67b6cc] dispatcher --uninstall retains a locked worktree and prints unlock before remove', { skip: os.platform() !== 'linux' && 'Linux crontab fixture' }, (t) => {
  const f = fixture(t);
  install(f.c, f.run);
  if (!f.lock()) f.git('-C', f.repo, 'worktree', 'lock', '--reason', 'owner lock', f.wt);
  const before = f.lock();
  const out = uninstall(f.c, f.run);
  assert.equal(f.schedule(), '0 5 * * * echo unrelated\n');
  assert.equal(f.lock(), before, 'schedule-only uninstall leaves the retained worktree and lock alone');
  assert.ok(fs.existsSync(f.wt));
  const unlock = out.indexOf('worktree unlock');
  const remove = out.indexOf('worktree remove');
  assert.ok(unlock >= 0 && remove > unlock, `the printed removal works on the locked worktree: ${out}`);
});

test('[2092-26c418] reinstalling a previously locked dispatcher preserves the owner’s reason', { skip: os.platform() !== 'linux' && 'Linux crontab fixture' }, (t) => {
  const f = fixture(t);
  f.git('-C', f.repo, 'worktree', 'add', '-q', '--detach', f.wt, 'origin/main');
  f.git('-C', f.repo, 'worktree', 'lock', '--reason', 'kept for the owner', f.wt);
  const out = install(f.c, f.run);
  assert.equal(f.lock(), 'locked kept for the owner');
  assert.match(out, /locked/, 'the installation says the existing worktree is locked too');
});

test('[2092-26c418] the registered 0.8.1 machine migration locks an existing scheduled dispatcher without reinstalling its schedule', { skip: os.platform() !== 'linux' && 'Linux crontab fixture' }, (t) => {
  const f = fixture(t);
  install(f.c, f.run);
  if (f.lock()) f.git('-C', f.repo, 'worktree', 'unlock', f.wt);
  const schedule = f.schedule();
  const writes = f.writes();
  const steps = due('0.8.0', '0.8.1').flatMap((entry) => entry.machine);
  assert.ok(steps.length, 'an upgrade to 0.8.1 has a registered machine migration for existing installations');
  const upgrade = () => {
    for (const id of steps) {
      assert.equal(typeof MACHINE[id], 'function', `registered migration ${id} is executable`);
      MACHINE[id]({ home: f.c.home, deployment: 'shop', env: { ...process.env, RT_PRODUCT_ROOT: f.repo, DISPATCH_WORKTREE: f.wt, DISPATCH_CRONTAB: f.c.crontab }, run: f.run });
    }
  };
  upgrade();
  assert.ok(f.lock(), 'the machine step locks the existing dispatcher');
  assert.match(f.lock(), /shop/);
  assert.match(f.lock(), /--uninstall/);
  upgrade();
  assert.equal(f.schedule(), schedule);
  assert.equal(f.writes(), writes, 'the migration never rewrites the installed schedule');
  f.git('-C', f.repo, 'worktree', 'unlock', f.wt);
  f.git('-C', f.repo, 'worktree', 'lock', '--reason', 'owner reason retained through upgrade', f.wt);
  upgrade();
  assert.equal(f.lock(), 'locked owner reason retained through upgrade');
});
