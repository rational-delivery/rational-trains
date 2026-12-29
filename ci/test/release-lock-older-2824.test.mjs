import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';

import { releaseLock, stateRoot, whatRuns } from '../../lib/files.mjs';
import { lockCommand, probe, tryHold } from '../../lib/lock.mjs';
import { targetLock } from '../../train/release-lock.mjs';
import { ask, homeOf } from './fixtures/release-lock.mjs';

/** @param {string} home */
function machineLock(home) {
  const lock = releaseLock(stateRoot(home));
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  return lock;
}

// protects: [2824-80b388] a new queue releasing into the target an older release's queue is releasing into (integration)
test('[2824-80b388] an older release first: a new one waits for it, says so and names it, then runs', async (t) => {
  const home = homeOf(t);
  const lock = machineLock(home);
  const older = tryHold(lock);
  fs.writeFileSync(`${lock}.json`, JSON.stringify({ pr: 41, cwd: '/x/shop-wt-41', since: '2026-12-27T21:14:48Z', pid: process.pid }));
  const next = ask(t, home, { pr: 42 });
  assert.match(await next.waits, /^== the machine's release lock is held by an older release of Rational Trains on this machine, PR #41 \(\/x\/shop-wt-41\) since 2026-12-27T21:14:48Z; waiting up to \d+ s$/);
  assert.equal(next.ended, false);
  fs.closeSync(older);
  assert.ok(await next.taken);
});

// protects: [2824-80b388] an older release's queue starting while new ones run, or never starting after them (process)
test('[2824-80b388] new ones first: an older one waits for them all, by the command it runs, then takes the lock', async (t) => {
  const home = homeOf(t);
  const lock = machineLock(home);
  const [one, two] = [ask(t, home, { repo: 'acme/shop' }), ask(t, home, { repo: 'acme/blog' })];
  assert.ok((await one.taken) && (await two.taken));
  const ran = path.join(home, 'ran');
  const [command, ...args] = lockCommand();
  const older = spawn(command, [...args, '-w', '120', '-E', '75', lock, 'touch', ran], { stdio: 'ignore' });
  const ended = once(older, 'exit');
  t.after(() => older.kill('SIGKILL'));
  await one.letGo();
  assert.equal(tryHold(lock), null, 'one new release left still keeps an exclusive holder out');
  assert.equal(fs.existsSync(ran), false);
  await two.letGo();
  assert.deepEqual([(await ended)[0], fs.existsSync(ran)], [0, true]);
});

// protects: [2824-789db2] an update or an uninstall going on under a running release (integration)
test('[2824-789db2] whatRuns names a running release under the new locks, and none once both have ended', async (t) => {
  const home = homeOf(t);
  const runs = () => whatRuns({ home, env: {}, deployment: null });
  const said = [`a release runs: it holds ${releaseLock(stateRoot(home))}`];
  const [one, two] = [ask(t, home, { repo: 'acme/shop' }), ask(t, home, { repo: 'acme/blog' })];
  await Promise.all([one.taken, two.taken]);
  assert.deepEqual(runs(), said);
  await one.letGo();
  assert.deepEqual(runs(), said);
  await two.letGo();
  assert.deepEqual([runs(), probe(targetLock('acme/shop', 'main', home))], [[], true]);
});
