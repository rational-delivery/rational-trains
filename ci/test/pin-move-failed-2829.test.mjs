// @ts-check
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';

import { holdLock, upgradeLock } from '../../lib/files.mjs';
import { readPin } from '../../lib/pin.mjs';
import { COPY_FILE, PUBLIC_SOURCE, releasesDir, SYSTEM_FOLDER } from '../../lib/system-root.mjs';
import { readActivation } from '../../train/activate.mjs';
import { check, formatRecord, hashes } from '../copy-integrity.mjs';
import { mover, onMain, PIN, pin, states, TERMINAL, typed, UNPIN } from './fixtures/pin-move.mjs';
import { committed, forge, git, mergedElsewhere, R3, read, tools, unmoved } from './fixtures/pinned-updates.mjs';

/** @typedef {import('./fixtures/pin-move.mjs').Mover} Mover */
/** @typedef {ReturnType<typeof forge>} Forge */

/** @param {(tool: string, args: string[]) => boolean} breaks @returns {import('../../train/update-trial.mjs').Run} */
const failing = (breaks) => (cmd, args, options) => (breaks(String(args[0] ?? ''), args) ? { status: 1, stdout: '  ❌ a new thing: it is wrong\n', stderr: 'Error: broken here' } : tools(() => false)(cmd, args, options));
const answer = (/** @type {{ out: string[] }} */ r) => JSON.parse(String(r.out.at(-1)));

/** Each step of the trial and of the change it makes, and how it fails here. @type {[string, RegExp, (p: Mover, g: Forge) => Record<string, any>][]} */
const FAILS = [
  ['the lay', /FAILED at laying the release.*[\s\S]*so the installed release is damaged/, (p) => {
    const file = path.join(releasesDir(p.home), R3, SYSTEM_FOLDER, 'README.md');
    const whole = fs.readFileSync(file);
    fs.appendFileSync(file, 'damaged\n');
    return { run: failing((_, args) => args.includes('remove') && (fs.writeFileSync(file, whole), false)) };
  }],
  ['git rm', /git rm --cached rational-trains failed: Error: broken here/, () => ({ run: failing((_, args) => args.includes('rm') && args.includes('--cached')) })],
  ['the proof', /git still tracks rational-trains\/ in the trial/, () => ({ run: failing((_, args) => args.includes('ls-files') && args.at(-1) === SYSTEM_FOLDER) })],
  ['the skills', /FAILED at the skills sync/, () => ({ run: failing((tool) => tool.endsWith('lib/skills.mjs')) })],
  ['the migration', /FAILED at the settings migration/, () => ({ run: failing((tool) => tool.endsWith('train/update-migrate.mjs')) })],
  ['the settings check', /FAILED at the settings check/, (p) => ({ run: failing((tool) => tool.endsWith('train/deployment.mjs') && readPin(p.trial) !== null) })],
  ['the smoke', /FAILED at the smoke/, (p) => ({ broken: (/** @type {string} */ root) => root === p.trial })],
  ['the notes', /the change: FAILED \(the release step failed/, () => ({ run: failing((tool) => tool.endsWith('train/update-release.mjs')) })],
  ['the push', /the change: FAILED \(git push failed/, () => ({ run: failing((_, args) => args.includes('push') && args.includes('-u')) })],
  ['the pull request', /the change: FAILED \(gh pr create failed/, (_, g) => ({ gh: (/** @type {string[]} */ args) => (args[1] === 'create' ? assert.fail('GitHub is away') : g.gh(args)) })],
];

// protects: a move that fails and leaves a product with no system, a trial in its way or a schedule that runs nothing (integration)
test('[2829-321fa1] a failure at each step of the trial leaves main, both checkouts and the schedule as they were, and no trial behind', async (t) => {
  const p = mover();
  for (const [step, said, how] of FAILS) {
    await t.test(step, async () => {
      const g = forge(p);
      const was = states(p);
      const r = await pin(p, { ...g, gh: (args) => g.gh(args) }, how(p, g));
      assert.match(r.text, said);
      assert.deepEqual([states(p), g.merged], [was, false], r.text);
      const { state, command } = answer(r);
      assert.deepEqual([r.code !== 0, state, command], [true, 'failed', PIN], r.text);
    });
  }
});

// protects: a dispatcher left with half a release after a merge that cannot be taken back by itself (integration)
test('[2829-6e58a4] a failed activation after the merge leaves the committed copy running and names both ways on, and the same command then finishes the move', async () => {
  const p = mover();
  const g = forge(p);
  const [was, line] = [git(p.wt, 'rev-parse', 'HEAD'), read(p.schedule)];
  const failed = await pin(p, g, { broken: (/** @type {string} */ root) => root !== p.trial });
  assert.deepEqual([failed.code, answer(failed).state, answer(failed).stage, answer(failed).command], [1, 'failed', 'activation', PIN], failed.text);
  assert.deepEqual([g.merged, git(p.wt, 'rev-parse', 'HEAD'), git(p.wt, 'status', '--porcelain'), readPin(p.wt), check(p.wt).state, read(p.schedule)], [true, was, '', null, 'ok', line]);
  assert.ok(failed.out.includes(`  fix what the activation names, then: ${PIN}`) && failed.out.includes(`  or go back to the committed copy: ${UNPIN}`), failed.text);

  const r = await pin(p, g);
  assert.deepEqual([r.code, answer(r).state, readPin(p.wt)?.release, check(p.wt).state], [0, 'updated', R3, 'ok'], r.text);
  assert.equal(readActivation(p.home, null)?.sha, git(p.origin, 'rev-parse', 'main'));
});

// protects: a person's edit of the copy overwritten by the release laid over it, once the readiness check has passed (process)
test('[2829-1ed671] an edit of the copy that reaches main between the check and the trial is refused and kept', async () => {
  const p = mover();
  const child = spawn(p.launcher, PIN.split(' ').slice(1), { cwd: p.home, env: { ...p.env, ...TERMINAL } });
  const closed = once(child, 'close');
  let said = '';
  const asked = new Promise((resolve) => child.stdout.on('data', (d) => (said += d).includes('[y/N]') && resolve(null)));
  child.stderr.on('data', (d) => (said += d));
  await Promise.race([asked, closed]);
  assert.match(said, /^ready to move to a pin$/m);
  committed(p, (at) => fs.appendFileSync(path.join(at, SYSTEM_FOLDER, 'README.md'), 'An edit.\n'));
  const was = states(p);
  child.stdin.end('y\n');
  const [status] = await closed;
  assert.deepEqual([status, states(p)], [1, was], said);
  assert.match(said, /^first: failed at trial: the trial failed at laying the release \(step 3\): the copy on origin\/main is not proven to be its release, and the move would lose what differs: changed rational-trains\/README\.md;/m);
  assert.match(String(onMain(p, `${SYSTEM_FOLDER}/README.md`).stdout), /An edit\.\n$/);
});

// protects: a fork's copy, or an edit that was recorded, replaced by another release of the same number (integration)
test('a copy whose record is not the release installed here is refused and kept, and so where the trial itself fetched that release', async () => {
  const p = mover();
  committed(p, (at) => {
    fs.appendFileSync(path.join(at, SYSTEM_FOLDER, 'README.md'), 'A line of our own.\n');
    fs.writeFileSync(path.join(at, COPY_FILE), formatRecord({ source: PUBLIC_SOURCE, commit: 'c0ffee1', files: hashes(at) }));
  });
  const was = states(p);
  const ready = typed(p, `${PIN} --yes`);
  assert.deepEqual([ready.status, states(p)], [2, was], ready.stdout + ready.stderr);
  assert.match(ready.stdout, /^refused {2}the release 0\.8\.13 installed here is not the one the copy on origin\/main records, .*\n(?:.*\n)*not ready: 1 refused$/m);
  for (const fetched of [false, true]) {
    if (fetched) fs.rmSync(path.join(releasesDir(p.home), R3), { recursive: true });
    const r = await pin(p, forge(p));
    assert.deepEqual([r.code, states(p)], [2, was], r.text);
    assert.match(r.text, /FAILED at laying the release.*[\s\S]*the release 0\.8\.13 installed here is not the one the copy on origin\/main records, .*: changed rational-trains\/README\.md\. Where the copy is right/);
  }
});

// protects: a pin already on main or in a checkout read as a refusal, so nothing ends the move this machine still owes (process)
test('[2829-a8fbf5] with the primary checkout pinned and the dispatcher still on the copy, the same command finishes the move; run once more, it changes nothing', () => {
  const p = mover();
  mergedElsewhere(p, { version: R3, pin: true });
  git(p.repo, 'pull', '-q', '--ff-only', 'origin', 'main');
  assert.deepEqual([readPin(p.repo)?.release, fs.existsSync(path.join(p.repo, SYSTEM_FOLDER, 'VERSION')), readPin(p.wt), check(p.wt).state], [R3, false, null, 'ok']);
  const dry = typed(p, `${PIN} --dry-run`);
  assert.deepEqual([dry.status, dry.stdout.split('\n')[0]], [0, `first: the system's files leave the repository, at ${R3}, going on from activation: its move (activation), the catch-up`], dry.stderr);

  const r = typed(p, PIN);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const at of [p.wt, p.repo]) assert.deepEqual([readPin(at)?.release, check(at).state, git(at, 'status', '--porcelain')], [R3, 'ok', ''], r.stdout);
  const was = [unmoved(p), read(p.schedule), readActivation(p.home, null)];
  const again = typed(p, PIN);
  assert.deepEqual([again.status, unmoved(p), read(p.schedule), readActivation(p.home, null)], [0, ...was], again.stdout + again.stderr);
  assert.equal(again.stdout.split('\n').filter((l) => /^first: on a pin of /.test(l)).length, 1, again.stdout);
});

// protects: a trial left by a run that was killed taken for a move to go on with, or a dry run that does not name it (process)
test('a run killed in its trial leaves the commands that drop it to a dry run and to the next run, and the move is then a fresh one, asked again', async () => {
  const p = mover();
  await assert.rejects(pin(p, forge(p), { run: failing((tool) => tool.endsWith('lib/skills.mjs') && assert.fail('killed')) }), /killed/);
  const was = states(p);
  const drop = `git -C ${p.repo} worktree remove --force ${p.trial} && git -C ${p.repo} branch -D rational-trains/v${R3}-pin`;
  const dry = typed(p, `${PIN} --dry-run`);
  assert.deepEqual([dry.status, dry.stdout.split('\n')[0]], [0, `first: a run cut short left its trial, rational-trains/v${R3}-pin, in ${p.trial}, with no pull request on record: drop it first: ${drop}, then ${PIN}`], dry.stderr);
  const lock = holdLock(upgradeLock(p.home));
  const live = typed(p, `${PIN} --dry-run`);
  fs.closeSync(Number(lock));
  assert.deepEqual([live.status, live.stdout, /^rt upgrade: a run is live already: /m.test(live.stderr)], [3, '', true], 'a live run has its trial there with no pull request yet, and nobody is told to drop it');
  const next = typed(p, PIN);
  assert.deepEqual([next.status, states(p), next.stdout.trimEnd().endsWith(`; run: ${drop}, then ${PIN}`)], [1, was, true], next.stdout + next.stderr);
  assert.equal(spawnSync('sh', ['-c', drop]).status, 0);
  assert.equal(typed(p, PIN, { answers: 'n\n' }).status, 2);
});
