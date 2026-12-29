import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { stateDir } from '../../lib/files.mjs';
import { SYSTEM_FOLDER } from '../../lib/system-root.mjs';
import { autopilotState, unattendedMerge } from '../../train/autopilot.mjs';
import { MACHINE_AGAIN } from '../../train/update.mjs';
import { BRANCH, CONF, copyOn, DECIDED, dir, elsewhere, forge, git, go, HEALTH, product, PRODUCT, QUEUED, SYSTEM, tools } from './fixtures/updated-product.mjs';

const queueLine = (p) => `cd ${p.trial} && GH_REPO=${PRODUCT} node ${SYSTEM_FOLDER}/train/release-queue.mjs --pr 7`;
/** The teammates' own step, which the run that finishes the update has to say. @param {string} text */
const teammates = (text) => assert.match(text, /^What your teammates do:\n {2}each teammate, once they pull main: .*--refresh, .* the pin v0\.3\.0\)$/m);
const machineLine = (p) => `cd ${p.repo} && ${MACHINE_AGAIN}`;

// protects: [2673-38e721] a merge with no terminal that skips the product's queue, or a finished update that never reads updated (integration)
test('[2673-f5d7bd] full, recorded on main: the pull request is merged through the queue with nobody asked, and the state is updated', async () => {
  const p = product([QUEUED, DECIDED]);
  const g = forge(p);
  const r = await go(p, g);
  assert.equal(r.code, 0, r.text);
  assert.deepEqual(r.outcome, { state: 'updated', stage: 'activation', pr: 7, why: null, command: null });
  assert.deepEqual([r.ran.queued, g.calls.includes('merge'), copyOn(p, 'main')], [1, false, '0.3.0']);
  assert.deepEqual(r.stages, ['trial', 'pull-request', 'merge', 'activation']);
  assert.match(r.text, /^the merge: allowed with nobody at the terminal, by origin\/main's RT_AUTOPILOT=full \(.*; the owner chose it on 2026-12-01\)$/m);
  assert.equal(git(p.wt, 'rev-parse', 'HEAD'), git(p.origin, 'rev-parse', 'main'));

  const again = await go(p, g);
  assert.deepEqual([again.code, again.outcome.state, g.opened, again.ran.queued], [0, 'updated', 1, 0], again.text);
});

// protects: [2673-38e721] a soft that main holds overruled by a checkout behind it, whose file still says full (integration)
test('[2673-f5d7bd] soft on main leaves the pull request open, waiting, with the reason, whatever the checkout still reads', async () => {
  const p = product([QUEUED, DECIDED]);
  elsewhere(p, 'main', 'RT_AUTOPILOT=soft');
  const g = forge(p);
  const r = await go(p, g);
  assert.equal(r.code, 0, r.text);
  const { why, ...rest } = r.outcome;
  assert.deepEqual(rest, { state: 'waiting', stage: 'merge', pr: 7, command: queueLine(p) });
  assert.match(why, /^PR #7: the merge is withheld with nobody at the terminal, by origin\/main's RT_AUTOPILOT=soft \(.*; the recorded decision, full 2026-12-01, names another mode\)$/);
  assert.deepEqual([g.state, r.ran.queued, copyOn(p, 'main')], ['OPEN', 0, '0.1.0']);

  elsewhere(p, 'main', 'RT_AUTOPILOT=nonsense');
  const broken = await go(p, g);
  assert.deepEqual([broken.outcome.state, broken.ran.queued, g.state], ['waiting', 0, 'OPEN'], broken.text);
  assert.match(broken.outcome.why, / by origin\/main's RT_AUTOPILOT=soft \(its setting cannot be read, .*: rational-trains\.product\.conf, line \d+: /);
});

// protects: a second pull request for one update, its cloud tests paid for twice, or a merge while the permission is not read (integration)
test('[2673-9f4c5c] a run goes on with the pull request an earlier one left open: its checks once, its merge once allowed, and no second one', async () => {
  const p = product([QUEUED, 'RT_STATIC_BASELINES=.rational/baseline']);
  const g = forge(p);
  const red = await go(p, g, { tests: () => ({ status: 1 }) });
  assert.equal(red.code, 1, red.text);
  assert.deepEqual([red.outcome.state, red.outcome.stage, red.outcome.pr, g.state], ['failed', 'checks', 7, 'OPEN'], red.text);

  const offline = tools({ lowers: ['baseline.json'], over: (cmd, args) => (args.join(' ').endsWith(`push -q origin ${BRANCH}`) ? { status: 128, stdout: '', stderr: 'fatal: no network' } : null) });
  const unpushed = await go(p, g, { run: offline });
  assert.deepEqual([unpushed.code, unpushed.outcome.state, unpushed.outcome.stage, unpushed.ran, unpushed.stages], [1, 'failed', 'checks', { queued: 0, tested: 1 }, ['checks']], unpushed.text);
  assert.deepEqual([unpushed.outcome.why, unpushed.outcome.command], ['PR #7: git push of the lowered baselines failed: fatal: no network', `cd ${p.repo} && node ${SYSTEM_FOLDER}/train/update.mjs --to v0.3.0`]);
  const still = await go(p, g, { run: offline });
  assert.deepEqual([still.code, still.outcome.state, still.outcome.why, still.ran.tested], [1, 'failed', 'PR #7: the commits it made are not pushed: fatal: no network', 0], still.text);

  const unrecorded = await go(p, g);
  assert.equal(unrecorded.code, 0, unrecorded.text);
  assert.deepEqual([unrecorded.outcome.state, unrecorded.outcome.stage, unrecorded.ran, unrecorded.stages], ['waiting', 'merge', { queued: 0, tested: 0 }, ['merge']], unrecorded.text);
  assert.equal(git(p.origin, 'rev-parse', BRANCH), git(p.trial, 'rev-parse', 'HEAD'), 'the baselines an earlier run lowered and did not push');
  assert.match(unrecorded.outcome.why, /RT_AUTOPILOT=full \(the system level, .*; no owner decision recorded\)$/);

  elsewhere(p, 'main', DECIDED);
  const unread = await go(p, g, { run: tools({ over: (cmd, args) => (args.includes(`origin/main:${CONF}`) ? { status: 128, stdout: '', stderr: 'fatal: bad object' } : null) }) });
  assert.deepEqual([unread.outcome.state, unread.ran.queued], ['waiting', 0], unread.text);
  assert.match(unread.outcome.why, /RT_AUTOPILOT not read \(fatal: bad object\)$/);

  const lock = path.join(stateDir(p.home, null), 'dispatch-lock.json');
  fs.writeFileSync(lock, JSON.stringify({ train: 9, startedAt: '2026-11-03T08:00:00Z' }));
  const busy = await go(p, g);
  assert.deepEqual([busy.code, busy.outcome.state, busy.ran.queued, g.state], [3, 'waiting', 0, 'OPEN'], busy.text);
  assert.match(busy.outcome.why, /^train #9 runs/);
  fs.rmSync(lock);

  const r = await go(p, g);
  assert.equal(r.code, 0, r.text);
  assert.deepEqual([r.outcome.state, r.outcome.pr, r.ran, g.opened, copyOn(p, 'main')], ['updated', 7, { queued: 1, tested: 0 }, 1, '0.3.0'], r.text);
  teammates(r.text);
  assert.equal(fs.existsSync(p.trial), false);
});

// protects: a merge made on GitHub that strands the update, its trial refused at every later run (integration)
test('[2673-371b74] a run after a merge made by hand goes to the machine step, the checkout pulled or not', async () => {
  for (const pulled of [false, true]) {
    const p = product([QUEUED]);
    const g = forge(p);
    const open = await go(p, g);
    assert.equal(open.outcome.state, 'waiting', open.text);
    g.merge();
    if (pulled) git(p.repo, 'pull', '-q', '--ff-only', 'origin', 'main');
    const r = await go(p, g);
    assert.equal(r.code, 0, r.text);
    assert.deepEqual([r.outcome.state, r.outcome.pr, r.stages, r.ran.queued, g.opened], ['updated', 7, ['activation'], 0, 1], r.text);
    teammates(r.text);
    assert.deepEqual([git(p.wt, 'rev-parse', 'HEAD'), fs.existsSync(p.trial)], [git(p.origin, 'rev-parse', 'main'), false]);
  }
});

// protects: a dispatcher its owner paused started again, on a release that failed its check, by the command the update offers (integration)
test("#2703 a failed health check offers --resume for its own hold alone, and the update again where the pause is the owner's", async () => {
  const owners = JSON.stringify({ at: '2026-11-03T08:00:00Z', reason: 'a holiday' });
  for (const by of ['owner', null, 'held']) {
    const p = product([DECIDED]);
    const g = forge(p);
    const [paused, health] = ['dispatch-paused.json', 'health.json'].map((name) => path.join(stateDir(p.home, null), name));
    fs.mkdirSync(path.dirname(paused), { recursive: true });
    if (by === 'owner') fs.writeFileSync(paused, owners);
    const resume = `cd ${p.repo} && ${SYSTEM_FOLDER}/train/dispatch.sh --resume`;
    const r = await go(p, g, { run: tools({ health: { ...HEALTH.failed, paused: by } }) });
    assert.deepEqual([r.outcome.state, r.outcome.why, r.outcome.command], ['failed', HEALTH.failed.line, by === 'held' ? resume : machineLine(p)], r.text);
    assert.equal(/--resume/.test(r.text), by === 'held', r.text);
    if (by !== 'owner') continue;
    assert.equal(fs.readFileSync(paused, 'utf8'), owners);
    fs.writeFileSync(health, JSON.stringify({ version: '0.3.0', verdict: 'health_failed', check: 'smoke', at: '2026-11-03T08:00:00Z' }));
    git(p.repo, 'pull', '-q', '--ff-only', 'origin', 'main');
    const later = await go(p, g, { check: true });
    assert.deepEqual([later.outcome.state, later.outcome.command], ['failed', machineLine(p)], later.text);
  }
});

// protects: [2673-38e721] a machine still on the old release, or one its health check holds, read as updated (integration)
test('[2673-fd2a30] a merged pull request whose activation fails is failed at activation, and the next run takes up the machine step', async () => {
  const p = product([DECIDED]);
  const g = forge(p);
  const r = await go(p, g, { run: tools({ candidate: { status: 1, stdout: 'FAILED  imports train/dispatch.mjs (exit 1)\n', stderr: '' } }) });
  assert.equal(r.code, 1, r.text);
  const { why, ...rest } = r.outcome;
  assert.deepEqual(rest, { state: 'failed', stage: 'activation', pr: 7, command: machineLine(p) });
  assert.match(why, /^FAILED at the smoke \(.*\); 0\.1\.0 \([0-9a-f]{8}\) stays installed$/);
  assert.deepEqual([g.state, r.ran.queued, g.mergedAt], ['MERGED', 0, git(p.origin, 'rev-parse', 'main^2')], 'no version file and no queue: merged at the commit it pushed alone');

  const held = await go(p, g, { run: tools({ health: HEALTH.failed }) });
  assert.deepEqual([held.outcome.state, held.outcome.stage, held.outcome.why, held.stages], ['failed', 'activation', 'health: FAILED at the smoke after v0.3.0', ['activation']], held.text);
  assert.equal(held.outcome.command, `cd ${p.repo} && ${SYSTEM_FOLDER}/train/dispatch.sh --resume`);
  assert.equal(g.opened, 1);

  git(p.repo, 'pull', '-q', '--ff-only', 'origin', 'main');
  const checked = async (version) => {
    fs.writeFileSync(path.join(stateDir(p.home, null), 'health.json'), JSON.stringify({ version, verdict: 'health_failed', check: 'smoke', at: '2026-11-03T08:00:00Z' }));
    return (await go(p, g, { check: true })).outcome;
  };
  const kept = await checked('0.3.0');
  assert.deepEqual([kept.state, kept.stage, kept.why], ['failed', 'activation', 'the last health check of v0.3.0 failed at smoke (2026-11-03T08:00:00Z)'], "kept in its file where the owner's own pause left no hold");
  assert.equal((await checked('0.1.0')).state, 'updated', "another release's failure is not this one's");
});

// protects: a pull request its person turned down reopened, merged or opened again by the next run (integration)
test('[2673-34bcbe] a pull request closed by a person is left closed, and said', async () => {
  const p = product([QUEUED]);
  const g = forge(p);
  await go(p, g);
  g.state = 'CLOSED';
  g.calls = [];
  elsewhere(p, 'main', DECIDED);
  const r = await go(p, g);
  assert.equal(r.code, 2, r.text);
  assert.deepEqual([r.outcome.state, r.outcome.pr, r.outcome.why], ['waiting', 7, 'PR #7: closed by a person, not merged: it is left closed']);
  assert.match(r.text, /^ {2}PR #7 of an earlier run: closed by a person, not merged: it is left closed; the trial is kept$/m);
  assert.deepEqual([g.calls, g.state, g.opened, r.ran.queued, fs.existsSync(p.trial), copyOn(p, 'main')], [['view'], 'CLOSED', 1, 0, true, '0.1.0']);
});

// protects: a person's own work on the update's branch merged with nobody at the terminal (integration)
test('#2673 a branch moved on by a commit that is not the update\'s, an edit in its folder, or no record of what was pushed: said and left', async () => {
  const p = product([QUEUED, DECIDED]);
  const g = forge(p);
  const stopped = await go(p, g, { queue: () => ({ status: 75 }) });
  assert.deepEqual([stopped.code, stopped.outcome.state, stopped.outcome.why], [3, 'waiting', "PR #7: another release into this branch holds the release lock"], stopped.text);
  const left = async (why) => {
    const r = await go(p, g);
    assert.deepEqual([r.code, r.outcome.state, r.outcome.stage, r.ran.queued, g.state], [2, 'waiting', 'merge', 0, 'OPEN'], r.text);
    assert.match(r.outcome.why, why);
    return r;
  };
  const version = path.join(p.trial, SYSTEM_FOLDER, 'VERSION');
  const was = fs.readFileSync(version, 'utf8');
  fs.writeFileSync(version, 'edited\n');
  await left(/ holds changes nobody committed$/);
  fs.writeFileSync(version, was);
  const notes = path.join(p.trial, 'notes.txt');
  fs.writeFileSync(notes, 'mine\n');
  await left(/ holds changes nobody committed$/);
  fs.rmSync(notes);

  const record = path.join(git(p.trial, 'rev-parse', '--absolute-git-dir'), 'rational-trains-update.json');
  fs.renameSync(record, `${record}.away`);
  const unrecorded = await left(/ left no record of what it pushed/);
  assert.equal(unrecorded.outcome.command, null);
  fs.renameSync(`${record}.away`, record);

  // The queue's own commit, pushed before GitHub went away, is no person's.
  const own = ({ worktree }) => {
    git(worktree, 'commit', '-q', '--allow-empty', '-m', 'chore: release through the queue (#614)');
    git(worktree, 'push', '-q', 'origin', BRANCH);
    g.down = true;
    return { status: 1 };
  };
  const queued = await go(p, g, { queue: own });
  assert.deepEqual([queued.code, queued.outcome.state, queued.outcome.stage, queued.outcome.why], [1, 'failed', 'merge', 'PR #7 reads not read (HTTP 502) after the queue exited 1'], queued.text);
  const away = await go(p, g);
  assert.deepEqual([away.code, away.outcome.state, away.outcome.why, away.ran.queued], [1, 'failed', 'PR #7: its state is not read (HTTP 502)', 0], away.text);
  g.down = false;

  elsewhere(p, BRANCH, '# a fix by hand');
  const moved = await left(/ its branch moved on from [0-9a-f]{8}, the last commit the update made, to [0-9a-f]{8}, a commit of someone else's$/);
  assert.equal(moved.outcome.command, queueLine(p));
  git(p.origin, 'update-ref', `refs/heads/${BRANCH}`, git(p.trial, 'rev-parse', 'HEAD'));

  const unverified = await go(p, g, { queue: () => (g.merge(), { status: 1 }) });
  assert.equal(unverified.code, 1, unverified.text);
  assert.deepEqual([unverified.outcome.state, unverified.outcome.stage, unverified.ran.queued], ['failed', 'merge', 1], unverified.text);
  assert.match(unverified.outcome.command, /prod-verify\.mjs --copy-update 0\.3\.0 /);
});

// protects: a release nobody verified read as a mere wait for the train that runs, its verify command lost (integration)
test('[2673-38e721] a queue that merged and then failed is failed with the verify command, though the machine step only waits', async () => {
  const p = product([QUEUED, DECIDED]);
  const g = forge(p);
  const lock = path.join(stateDir(p.home, null), 'dispatch-lock.json');
  const queue = () => (g.merge(), fs.writeFileSync(lock, JSON.stringify({ train: 9, startedAt: '2026-11-03T08:00:00Z' })), { status: 1 });
  const r = await go(p, g, { queue });
  assert.deepEqual([r.code, r.outcome.state, r.outcome.stage, r.outcome.pr], [3, 'failed', 'merge', 7], r.text);
  assert.match(r.outcome.why, /^PR #7 is merged, but the queue then exited 1: the release is not verified; train #9 runs/);
  assert.match(r.outcome.command, /prod-verify\.mjs --copy-update 0\.3\.0 /);
});

// protects: a permission read out of a mode whose settings are broken, unrecorded or recorded for the other mode (unit)
test('[2673-f5d7bd] unattendedMerge allows only a full that its recorded decision names', () => {
  const said = (mode, decided) => unattendedMerge(autopilotState({ resolve: () => (mode ? { value: mode, level: 'project', file: CONF, line: 1 } : assert.fail(`${CONF} is broken`)), atLevel: (key, level) => (level === 'system' ? 'full' : decided) }));
  const allowed = [['full', 'full 2026-12-01'], ['full', null], ['full', 'soft 2026-12-01'], ['soft', 'soft 2026-12-01'], ['soft', 'full 2026-12-01'], [null, 'full 2026-12-01']].map(([m, d]) => said(m, d).allowed);
  assert.deepEqual(allowed, [true, false, false, false, false, false]);
  assert.match(said(null, 'full 2026-12-01').why, /cannot be read.*is broken/);
});

// protects: a caller of --json left with no line to read, or a person's --yes taken for a run nobody watches (process)
test('[2673-38e721] on the command line --json ends stdout with the outcome even where the checkout is refused; --yes beside --unattended is a usage error', () => {
  const none = path.join(dir, 'no-such-checkout');
  const run = (...args) => spawnSync(process.execPath, [path.join(SYSTEM, 'train/update.mjs'), '--root', none, ...args], { cwd: dir, encoding: 'utf8' });
  const refused = run('--unattended', '--json');
  assert.equal(refused.status, 2, refused.stderr);
  assert.deepEqual(JSON.parse(refused.stdout.trim().split('\n').at(-1)), { state: 'failed', stage: 'trial', pr: null, why: `--root ${none}: no such folder`, command: null });
  const both = run('--yes', '--unattended');
  assert.equal(both.status, 2);
  assert.match(both.stderr, /^node rational-trains\/train\/update\.mjs .*\[--yes \| --unattended\]/);
});
