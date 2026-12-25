import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { inDir, repo, shIn } from '../../cloud-reviewer/test/fixtures/queue-car.mjs';
import { stateRoot } from '../../lib/files.mjs';
import { stateDbFile } from '../../lib/state-db.mjs';
import { SYSTEM_FOLDER, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { readAfter } from '../../train/ops/core/upgrade.mjs';
import { upgradeRuns } from '../../train/ops/node/posts.mjs';
import { permissionHold } from '../../train/queue-holds.mjs';
import { releaseCar } from '../../train/release-queue.mjs';
import { releaseQueue } from '../../train/update.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'update-leftovers-2710-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const CONF = 'rational-trains.product.conf';
const ALLOWED = 'RT_AUTOPILOT=full\nRT_AUTOPILOT_DECIDED=full 2026-12-01\n';

/** An unattended update's merge into main; `meanwhile` answers a call of the queue's, or returns undefined for the call itself. */
async function merging(t, meanwhile) {
  const r = repo();
  t.after(() => fs.rmSync(r.dir, { recursive: true, force: true }));
  r.w(CONF, ALLOWED);
  r.g('add', CONF);
  r.g('commit', '-qm', 'the owner allows it');
  r.g('push', '-q', 'origin', 'main');
  r.g('checkout', '-qb', 'car');
  r.w(`${SYSTEM_FOLDER}/VERSION`, '0.3.0\n');
  r.g('add', '-A');
  r.g('commit', '-qm', 'the update');
  const entry = r.g('rev-parse', 'HEAD').trim();
  r.g('checkout', '-q', 'main');
  r.w('src/other.js', 'export const other = 1;\n');
  r.g('add', '-A');
  r.g('commit', '-qm', 'main moved on before the queue began');
  r.g('push', '-q', 'origin', 'main');
  r.g('checkout', '-q', 'car');
  const base = shIn(r.work);
  const takeBack = () => {
    const other = fs.mkdtempSync(path.join(dir, 'elsewhere-'));
    r.git('clone', '-q', '-b', 'main', 'origin.git', other);
    fs.writeFileSync(path.join(other, CONF), 'RT_AUTOPILOT=soft\n');
    const at = ['-C', other, '-c', 'user.name=t', '-c', 'user.email=t@t'];
    r.git(...at, 'commit', '-qam', 'the owner takes it back');
    r.git(...at, 'push', '-q', 'origin', 'main');
  };
  const sh = (cmd, args) => {
    meanwhile({ cmd, args, takeBack });
    return base.sh(cmd, args);
  };
  const file = path.join(fs.mkdtempSync(path.join(dir, 'held-')), 'why');
  const out = await inDir(r.work, () => releaseCar({ pr: 9, sh, log: () => {}, headWaitMs: 0, permission: permissionHold(file, {}), mainStartImpl: () => ({ copyUpdate: { version: '0.3.0', files: [], prefix: `${SYSTEM_FOLDER}/` } }), recordImpl: async () => assert.fail('a held merge is no stop of the queue') }));
  const called = (...words) => base.calls.filter((c) => words.every((w, i) => c[i] === w)).length;
  return { out, why: fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null, merges: called('gh', 'pr', 'merge'), pushes: called('git', 'push'), entry, at: r.g('rev-parse', 'HEAD').trim() };
}
/** Runs `then` once, at the first call `at` names. */
const once = (at, then) => {
  let done = false;
  return (call) => {
    if (done || !at(call)) return;
    done = true;
    then(call);
  };
};
const testing = ({ cmd }) => cmd === `${systemPrefix()}ci/cloud-test.sh`;
const headRead = ({ cmd, args }) => cmd === 'gh' && args[1] === 'view' && args.includes('headRefOid');

// protects: [2710-8cea94] a permission taken back after the queue has its lock read as a main that moved, a failure with no word of the owner's (integration)
test('[2710-8cea94] a permission taken back during the tests, or during the last wait for the head, holds the merge with its reason', async (t) => {
  const tested = await merging(t, once(testing, ({ takeBack }) => takeBack()));
  assert.match(tested.out.held.why, /^RT_AUTOPILOT=soft \(/);
  assert.deepEqual([tested.why, tested.merges, tested.pushes, tested.at], [tested.out.held.why, 0, 0, tested.entry], "nothing pushed, and the branch back at the pull request's head");

  const waited = await merging(t, once(headRead, ({ takeBack }) => takeBack()));
  assert.match(waited.out.held.why, /^RT_AUTOPILOT=soft \(/);
  assert.deepEqual([waited.why, waited.merges, waited.pushes, waited.at], [waited.out.held.why, 0, 1, waited.out.head]);
});

// protects: [2710-8cea94] a merge made while nobody can say whether its owner still allows it (integration)
test('[2710-8cea94] a permission that cannot be read at the merge holds it, and one that stands merges once', async (t) => {
  let waiting = false;
  const unread = await merging(t, (call) => {
    waiting ||= headRead(call);
    if (waiting && call.args.includes('+refs/heads/main:refs/remotes/origin/main')) throw Object.assign(new Error('Command failed: git fetch'), { stderr: 'fatal: no network\nmore' });
  });
  assert.deepEqual([unread.out.held.why, unread.why, unread.merges], ['RT_AUTOPILOT not read (fatal: no network)', 'RT_AUTOPILOT not read (fatal: no network)', 0]);

  const stands = await merging(t, () => {});
  assert.deepEqual([stands.out.held, stands.why, stands.merges], [undefined, null, 1]);
});

// protects: [2710-5cfe1e] a car's merge into a train branch, or a train's release, held by a permission that is not theirs (process)
test("[2710-5cfe1e] the queue takes --unattended for a merge into main with no train alone", () => {
  const home = fs.mkdtempSync(path.join(dir, 'home-'));
  for (const more of [['--train', '5'], ['--target', 'train/0.8.10'], ['--target', 'train/0.8.10', '--train', '5']]) {
    const r = spawnSync(process.execPath, [path.join(systemRoot(), 'train/release-queue.mjs'), '--pr', '7', '--unattended', path.join(home, 'why'), ...more], { cwd: home, env: { ...process.env, HOME: home }, encoding: 'utf8' });
    assert.deepEqual([r.status, /^usage: .*--pr N --unattended <file>$/m.test(r.stderr), fs.existsSync(path.join(stateRoot(home), 'release.lock'))], [2, true, false], r.stderr);
  }
});

// protects: [2710-8cea94] an unattended rollback merged by an older release's queue, which never reads the permission again (unit)
test("[2710-8cea94] a queue that cannot read the permission again is not started with nobody at the terminal, and is for a person's yes", () => {
  const worktree = fs.mkdtempSync(path.join(dir, 'older-'));
  const queue = path.join(worktree, SYSTEM_FOLDER, 'train/release-queue.mjs');
  fs.mkdirSync(path.dirname(queue), { recursive: true });
  fs.writeFileSync(queue, '// an older queue\n');
  const heldTo = path.join(worktree, 'why');
  const spawned = [];
  const spawn = (_cmd, args) => (spawned.push(args), { status: 0 });
  const at = { worktree, pr: '7', repo: 'example-owner/example-product' };
  assert.deepEqual([releaseQueue({ ...at, heldTo }, spawn).status, spawned], [3, []]);
  assert.match(fs.readFileSync(heldTo, 'utf8'), /not read again before the merge/);
  assert.equal(releaseQueue(at, spawn).status, 0);
  fs.copyFileSync(path.join(systemRoot(), 'train/release-queue.mjs'), queue);
  assert.equal(releaseQueue({ ...at, heldTo }, spawn).status, 0);
  assert.deepEqual(spawned, [[queue, '--pr', '7'], [queue, '--pr', '7', '--unattended', heldTo]]);
});

// protects: [2710-1dbed1] the update a page follows gone from it as if there were none, at the first read of its record that fails (integration)
test('[2710-1dbed1] an answer whose record is not read keeps the machine and the hop the page last showed', async () => {
  const home = fs.mkdtempSync(path.join(dir, 'home-'));
  fs.mkdirSync(path.dirname(stateDbFile(home)), { recursive: true });
  fs.writeFileSync(stateDbFile(home), 'no database, and long enough to be read as the header of one');
  const u = upgradeRuns({ product: home, stateDir: () => stateRoot(home), hub: null, log: () => {}, prefix: () => '', release: () => null, home, run: async () => ({ code: 0, out: '{}', err: '' }), launch: async () => assert.fail('a run was started') });
  const was = { hop: { to: '9.1.0' }, machine: { to: '9.1.0', run: { live: true } }, unread: null };
  const now = readAfter(was, await u.view(false));
  assert.deepEqual([now.hop, now.machine], [was.hop, was.machine]);
  assert.match(now.unread, /^the upgrade's record is not read \(.*state\.db: file is not a database\)$/);
  const { status, body } = await u.start('catch-up');
  assert.deepEqual([status, body.refused], [409, `${now.unread}: nothing was started`]);
});
