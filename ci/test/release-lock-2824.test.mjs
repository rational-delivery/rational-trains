import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { MACHINE_OWN } from '../../train/uninstall.mjs';
import { moveState, OWN_STATE, releaseLock, stateRoot } from '../../lib/files.mjs';
import { probe, tryHold } from '../../lib/lock.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { targetLock } from '../../train/release-lock.mjs';
import { ask, endedPid, homeOf } from './fixtures/release-lock.mjs';

const CAR = { pr: 5, target: 'train/0.8.13' };
const TRAIN = { pr: 9, target: 'main', branch: 'train/0.8.13' };

// protects: [2824-b19550] one product's release waiting on another's (integration)
test('[2824-b19550] two releases of two repositories hold their locks at the same time, and neither waits', async (t) => {
  const home = homeOf(t);
  const [one, two] = [ask(t, home, { repo: 'acme/shop' }), ask(t, home, { repo: 'acme/blog' })];
  assert.ok((await one.taken) && (await two.taken), 'both held at once');
  assert.deepEqual([one.said, two.said], [[], []]);
});

// protects: [2824-b19550] two keys of one spelling sharing a file, or one that leaves the state folder (unit)
test('[2824-b19550] each repository and target has a file of its own, a safe name in the state root', (t) => {
  const home = homeOf(t);
  const keys = [['a-b/c', 'main'], ['a/b-c', 'main'], ['a/b', 'train/0.8'], ['a/b', 'train-0.8'], ['a/b', 'Main'], ['a/b', 'main'], ['a/b', `../${'x'.repeat(300)}`]];
  const files = keys.map(([repo, target]) => targetLock(repo, target, home));
  assert.equal(new Set(files).size, keys.length);
  for (const file of files) {
    assert.equal(path.dirname(file), stateRoot(home));
    assert.match(path.basename(file), /^release-[a-z0-9._-]{1,120}-[0-9a-f]{16}\.lock$/);
    for (const name of [path.basename(file), `${path.basename(file)}.json`]) assert.ok(OWN_STATE.test(name) && MACHINE_OWN.test(name), `${name}: moved with the state, named by the last removal`);
  }
});

// protects: [2824-032f41] two releases into one branch interleaving (integration)
test('[2824-032f41] two releases into one target run one after the other, the second naming the first, in another case too', async (t) => {
  for (const repo of ['acme/shop', 'ACME/Shop']) {
    const home = homeOf(t);
    const first = ask(t, home, { pr: 41 });
    await first.taken;
    const second = ask(t, home, { pr: 42, repo });
    assert.match(await second.waits, /^== this target's release lock \(main of acme\/shop\) is held by PR #41 \(.+\) since \d{4}-.+; waiting up to \d+ s$/i);
    assert.equal(second.ended, false);
    await first.letGo();
    assert.ok(await second.taken, repo);
  }
});

// protects: [2824-a3933e] a car merged into the branch whose release is under test, or the two waiting on each other (integration)
test("[2824-a3933e] a train's release into main and a car's release into its branch never run together, whichever starts first", async (t) => {
  for (const [first, second, whose] of [[CAR, TRAIN, "the train branch's"], [TRAIN, CAR, "this target's"]]) {
    const home = homeOf(t);
    const one = ask(t, home, first);
    await one.taken;
    const two = ask(t, home, second);
    assert.ok((await two.waits).startsWith(`== ${whose} release lock (train/0.8.13 of acme/shop) is held by PR #${first.pr} (`), two.said.join('\n'));
    assert.equal(two.ended, false);
    await one.letGo();
    assert.ok(await two.taken);
  }
});

// protects: [2824-a3933e] a release waiting for ever behind one that holds nothing it needs (integration)
test("[2824-a3933e] another train's car and a hotfix's branch take no key of the release into main", async (t) => {
  const home = homeOf(t);
  const release = ask(t, home, TRAIN);
  const other = ask(t, home, { pr: 6, target: 'train/0.9.0' });
  assert.ok((await release.taken) && (await other.taken));
  assert.deepEqual([release.said, other.said], [[], []]);
  await release.letGo();
  const hotfix = ask(t, home, { pr: 7, target: 'main', branch: 'fix/7-x' });
  const car = ask(t, home, CAR);
  assert.ok((await hotfix.taken) && (await car.taken));
});

// protects: [2824-a3933e] a train's release that starts without its branch's key, its PR's branch unread (integration)
test("[2824-a3933e] a PR whose branch cannot be read takes nothing, and neither does one whose wait ran out", async (t) => {
  const home = homeOf(t);
  const unread = ask(t, home, { ...TRAIN, branchOf: () => { throw new Error('gh: HTTP 502'); } });
  await assert.rejects(unread.taken, /PR #9's branch could not be read \(gh: HTTP 502\)/);
  const main = targetLock('acme/shop', 'main', home);
  assert.deepEqual([probe(main), fs.existsSync(`${main}.json`)], [true, false]);
  await ask(t, home, CAR).taken;
  const late = ask(t, home, { ...TRAIN, waitS: 0 });
  assert.equal(await late.taken, null);
  assert.equal(late.said.at(-1), '== the release lock was not free in time; nothing was released');
  assert.deepEqual([probe(main), fs.existsSync(`${main}.json`)], [true, false]);
});

// protects: [2824-a3933e] the queue itself never asking for its train branch's key (process)
test("[2824-a3933e] the queue reads its PR's branch and waits for that train branch's key, exit 75", (t) => {
  const home = homeOf(t);
  fs.writeFileSync(path.join(home, 'gh.out'), 'train/0.8.13\n');
  const lock = targetLock(REPO, 'train/0.8.13', home);
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  const fd = tryHold(lock);
  t.after(() => fs.closeSync(fd));
  const queue = (...more) => spawnSync(process.execPath, [path.join(systemRoot(), 'train/release-queue.mjs'), '--pr', '9', '--dry-run', ...more], { cwd: home, env: { ...process.env, HOME: home, RT_STUB_ANSWERS: home }, encoding: 'utf8' });
  const r = queue('--wait', '1');
  const [waits, ...rest] = r.stdout.split('\n');
  assert.ok(waits.startsWith(`== the train branch's release lock (train/0.8.13 of ${REPO}) is held; waiting up to `), r.stdout);
  assert.deepEqual([r.status, rest], [75, ['== the release lock was not free in time; nothing was released', '']], r.stderr);
  assert.deepEqual([queue('--wait', 'soon').status, probe(targetLock(REPO, 'main', home))], [2, true]);
});

// protects: [2824-31ad07] a run that was killed named as the holder of a lock another run has (integration)
test('[2824-31ad07] a killed run\'s note, new or old, never names a holder that has ended', async (t) => {
  const home = homeOf(t);
  const pid = endedPid();
  const killed = JSON.stringify({ pr: 40, cwd: '/x/shop-wt-40', since: '2026-12-27T21:14:48Z', pid });
  const stale = `; its note names PR #40 (pid ${pid}, since 2026-12-27T21:14:48Z), a run that has ended, so the note is stale and the holder unnamed; waiting up to `;
  const [own, old] = [targetLock('acme/shop', 'main', home), releaseLock(stateRoot(home))];
  fs.mkdirSync(stateRoot(home), { recursive: true });
  for (const [lock, held] of [[own, "this target's release lock (main of acme/shop) is held"], [old, "the machine's release lock is held by an older release of Rational Trains on this machine"]]) {
    fs.writeFileSync(`${lock}.json`, killed);
    const fd = tryHold(lock);
    const next = ask(t, home, { pr: 42 });
    assert.ok((await next.waits).startsWith(`== ${held}${stale}`), next.said.join('\n'));
    fs.closeSync(fd);
    assert.ok(await next.taken);
    if (lock === own) assert.match(next.said.at(-1), /^== a stale lock note from PR #40 .* is replaced/);
    await next.letGo();
    assert.equal(fs.existsSync(`${own}.json`), false, 'its own note goes with it');
  }
  const free = ask(t, home, { pr: 43 });
  await free.taken;
  assert.deepEqual(free.said, [], "an old note is not read while nothing holds the machine's lock");
  assert.equal(fs.readFileSync(`${old}.json`, 'utf8'), killed, 'and never written');
});

// protects: [2824-032f41] a move of the state leaving a second lock of one target behind (integration)
test('[2824-032f41] --move-state carries a target\'s lock as one inode, and is refused while a release runs', async (t) => {
  const home = homeOf(t);
  const legacy = path.join(home, '.gstack');
  fs.mkdirSync(legacy);
  fs.writeFileSync(path.join(legacy, 'release.lock'), '');
  const run = ask(t, home, {});
  await run.taken;
  const lock = targetLock('acme/shop', 'main', home);
  assert.equal(path.dirname(lock), legacy);
  assert.throws(() => moveState(home, { crontab: '' }), /a release holds/);
  await run.letGo();
  const { ino } = fs.statSync(lock);
  assert.ok(moveState(home, { crontab: '' }).includes(path.basename(lock)));
  assert.deepEqual([fs.statSync(targetLock('acme/shop', 'main', home)).ino, fs.statSync(lock).ino], [ino, ino]);
});

// protects: [2824-032f41] a lock made in the old state folder during its move, beside the one a later release makes in the new (integration)
test('[2824-032f41] a target\'s lock that a state move missed is let go and taken again in the new folder', async (t) => {
  const home = homeOf(t);
  const legacy = path.join(home, '.gstack');
  fs.mkdirSync(legacy);
  fs.writeFileSync(path.join(legacy, 'release.lock'), '');
  const old = targetLock('acme/shop', 'main', home);
  let moved = 0;
  const branchOf = () => {
    if (moved++) return 'feat/1-x';
    fs.renameSync(old, `${home}/missed`);
    moveState(home, { crontab: '' });
    fs.renameSync(`${home}/missed`, old);
    return 'feat/1-x';
  };
  assert.ok(await ask(t, home, { branchOf }).taken);
  const now = targetLock('acme/shop', 'main', home);
  assert.notEqual(path.dirname(now), legacy);
  assert.deepEqual([probe(now), probe(old), fs.existsSync(`${now}.json`)], [false, true, true]);
});
