import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { announcement, CALL_LIMIT_MS, changelogSection, cloudRunCache, KILL_SIGNAL, liveSh, nextVersion, placeNotes, PR_HEAD_FIELDS, releaseCar, retitle, stopHint, whatsNewSection, withChangelog, withWhatsNew } from '../../train/release-queue.mjs';
import { carLastRun, passedBefore, passedOnHead } from '../../train/queue-skip.mjs';
import { checkReviews, reviewsRefusal, roundsFile } from '../../train/queue-reviews.mjs';
import { evidenceRefusal } from '../../train/queue-evidence.mjs';
import { checkDoneIds } from '../../train/queue-done-ids.mjs';
import { evidenceOf } from '../lib/report-evidence.mjs';
import { openDatabase } from '../../lib/sqlite.mjs';
import { query, readyJournal } from '../../quality/sqlite-journal.mjs';
import { releaseLock, stateRoot } from '../../lib/files.mjs';
import { probe, tryHold } from '../../lib/lock.mjs';
import { reviewsDir } from '../../lib/reviewers.mjs';
import { REPO } from '../../lib/test-names.mjs';
import { targetLock } from '../../train/release-lock.mjs';
import { rideBars } from '../../quality/ride.mjs';
import { systemPrefix } from '../../lib/system-root.mjs';
import { oneSide } from '../../ci/test/fixtures/product.mjs';
import { CHANGELOG, entry, inDir, repo, shIn, trainCar, WHATSNEW, wn } from './fixtures/queue-car.mjs';

const QUEUE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../train/release-queue.mjs');
// One car on main as 0.1.11 while ours, also made as 0.1.11, waits: what a parallel train does.
function race({ conflictOutside = false } = {}) {
  const r = repo();
  r.g('checkout', '-qb', 'car');
  r.w('src/car.js', 'export const car = 1;\n');
  if (conflictOutside) r.w('src/shared.js', 'export const a = 2;\n');
  r.w('VERSION', '0.1.11.0\n');
  r.w('apps/web/package.json', '{\n  "name": "app",\n  "version": "0.1.11"\n}\n');
  r.w('apps/web/src/utils/changelog.generated.json', '["0.1.11"]\n');
  r.w('CHANGELOG.md', CHANGELOG([entry('0.1.11', 'ours'), entry('0.1.10', 'ten')]));
  r.w('apps/web/src/content/release-notes.md', WHATSNEW([wn('0.1.11', 'Ours.'), wn('0.1.10', 'Ten.')]));
  r.g('add', '-A');
  r.g('commit', '-qm', 'car');
  r.g('checkout', '-q', 'main');
  r.w('src/other.js', 'export const other = 1;\n');
  if (conflictOutside) r.w('src/shared.js', 'export const a = 3;\n');
  r.w('VERSION', '0.1.11.0\n');
  r.w('apps/web/package.json', '{\n  "name": "app",\n  "version": "0.1.11"\n}\n');
  r.w('apps/web/src/utils/changelog.generated.json', '["0.1.11"]\n');
  r.w('CHANGELOG.md', CHANGELOG([entry('0.1.11', 'theirs'), entry('0.1.10', 'ten')]));
  r.w('apps/web/src/content/release-notes.md', WHATSNEW([wn('0.1.11', 'Theirs.'), wn('0.1.10', 'Ten.')]));
  r.g('add', '-A');
  r.g('commit', '-qm', 'other car');
  r.g('push', '-q', 'origin', 'main');
  r.g('checkout', '-q', 'car');
  return r;
}

test('a car whose version was taken is released as the next free one, notes and all', async () => {
  const r = race();
  try {
    const { sh, calls } = shIn(r.work);
    const out = await inDir(r.work, () => releaseCar({ pr: 9, releaseDate: () => '2026-10-08', sh, log: () => {} }));
    assert.equal(out.version, '0.1.12.0');
    const read = (f) => fs.readFileSync(path.join(r.work, f), 'utf8');
    assert.equal(read('VERSION'), '0.1.12.0\n');
    assert.match(read('apps/web/package.json'), /"version": "0\.1\.12"/);
    assert.equal(read('apps/web/src/utils/changelog.generated.json'), '["0.1.12"]\n');
    assert.equal(changelogSection(read('CHANGELOG.md'), '0.1.12'), entry('0.1.12', 'ours'));
    assert.equal(changelogSection(read('CHANGELOG.md'), '0.1.11'), entry('0.1.11', 'theirs'));
    assert.equal(whatsNewSection(read('apps/web/src/content/release-notes.md'), '0.1.12'), wn('0.1.12', 'Ours.'));
    assert.equal(whatsNewSection(read('apps/web/src/content/release-notes.md'), '0.1.11'), wn('0.1.11', 'Theirs.'));
    assert.ok(fs.existsSync(path.join(r.work, 'src/other.js')), "the target's work is in");
    assert.equal(calls.some((c) => c[0] === 'git' && c[1] === 'rebase'), false);
    const order = calls.map((c) => c.slice(0, 2).join(' '));
    assert.ok(order.indexOf(`${systemPrefix()}ci/cloud-test.sh release-queue`) < order.indexOf('gh pr'), 'tested before merged');
    assert.ok(calls.some((c) => c[0] === 'gh' && c[2] === 'edit' && c.includes('v0.1.12.0 feat: ours (#9)')));
    assert.ok(calls.some((c) => c[0] === 'node' && c[1] === `${systemPrefix()}quality/prod-verify.mjs` && c.includes('0.1.12')));
    assert.deepEqual(out.files.sort(), ['CHANGELOG.md', 'VERSION', 'apps/web/package.json', 'apps/web/src/content/release-notes.md', 'apps/web/src/utils/changelog.generated.json', 'src/car.js'].sort());
    assert.match(out.announcement, /PR #9 merged into main as v0\.1\.12\.0; .* Next free version: 0\.1\.13\./);
    assert.match(out.announcement, /src\/car\.js/);
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

test('a conflict outside the release files, or red tests on the merged tree, stops the release', async () => {
  const r = race({ conflictOutside: true });
  try {
    const { sh, calls } = shIn(r.work);
    await assert.rejects(inDir(r.work, () => releaseCar({ pr: 9, releaseDate: () => '2026-10-08', sh, log: () => {} })), /bring origin\/main in: conflicts outside the release files: src\/shared\.js/);
    assert.equal(calls.some((c) => c[0] === 'gh' && !c.includes(PR_HEAD_FIELDS)), false, "no gh call but the start's read");
    assert.equal(r.g('status', '--porcelain').trim(), '', 'the merge is aborted');
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
  const s = race();
  try {
    const { sh, calls } = shIn(s.work, { testsFail: true });
    await assert.rejects(inDir(s.work, () => releaseCar({ pr: 9, releaseDate: () => '2026-10-08', sh, log: () => {}, localTests: false })), new RegExp(String.raw`cloud tests on the tree being merged: ${systemPrefix()}ci\/cloud-test\.sh exited 1`));
    assert.equal(calls.some((c) => c[0] === 'gh' && c[2] === 'merge'), false);
  } finally {
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

// protects: a queue on RT_GCP_PROJECT=none names its stop "tests", not "cloud tests" (#663)
test('#663 red tests on this machine stop the release at "tests on the tree being merged"', async () => {
  const local = race();
  try {
    const { sh } = shIn(local.work, { testsFail: true });
    await assert.rejects(inDir(local.work, () => releaseCar({ pr: 9, releaseDate: () => '2026-10-08', sh, log: () => {}, localTests: true })), { message: /^tests on the tree being merged: / });
  } finally {
    fs.rmSync(local.dir, { recursive: true, force: true });
  }
});

test('into a train branch: no version, a fragment, the preview checked', { skip: oneSide() }, async () => {
  const r = repo();
  try {
    r.g('checkout', '-qb', 'train/0.5.x');
    r.g('push', '-q', 'origin', 'train/0.5.x');
    r.g('checkout', '-qb', 'car');
    r.w('src/car.js', 'export const car = 1;\n');
    r.g('add', '-A');
    r.g('commit', '-qm', 'car');
    const { sh, calls } = shIn(r.work);
    await assert.rejects(inDir(r.work, () => releaseCar({ pr: 9, releaseDate: () => '2026-10-08', target: 'train/0.5.x', train: 7, sh, log: () => {} })), /brings its note as changelog\.d\/9\.md, and this one does not/);
    r.w('VERSION', '0.1.11.0\n');
    r.w('changelog.d/9.md', '- **A car.** It does a thing (#9).\n');
    r.g('add', '-A');
    r.g('commit', '-qm', 'a bump it should not have');
    await assert.rejects(inDir(r.work, () => releaseCar({ pr: 9, releaseDate: () => '2026-10-08', target: 'train/0.5.x', train: 7, sh, log: () => {} })), /carries no version and no notes, but this one changes VERSION/);
    r.w('VERSION', '0.1.10.0\n');
    r.g('add', '-A');
    r.g('commit', '-qm', 'no bump');
    calls.length = 0;
    const said = [];
    const out = await inDir(r.work, () => releaseCar({ pr: 9, releaseDate: () => '2026-10-08', target: 'train/0.5.x', train: 7, sh, log: (l) => said.push(l) }));
    assert.equal(out.version, null);
    assert.equal(out.announcement, null);
    assert.equal(said.at(-1), "== no announcement to send: PR #9 is a car merged into train/0.5.x, and the train's status comment carries it; only a release into main is announced (#779)");
    assert.ok(!said.some((l) => /Release announcement|Files it touched/.test(String(l))), 'nothing a session could send');
    assert.equal(fs.readFileSync(path.join(r.work, 'VERSION'), 'utf8'), '0.1.10.0\n');
    assert.equal(calls.some((c) => c[1] === `${systemPrefix()}quality/prod-verify.mjs`), false);
    const failing = (cmd, args, opts) => (cmd === 'node' && args[0] === `${systemPrefix()}train/preview-verify.mjs` ? (() => { throw new Error('NOT ON PREVIEW'); })() : sh(cmd, args, opts));
    r.w('src/car.js', 'export const car = 2;\n');
    r.g('add', '-A');
    r.g('commit', '-qm', 'again');
    const err = await inDir(r.work, () => releaseCar({ pr: 9, releaseDate: () => '2026-10-08', target: 'train/0.5.x', train: 7, sh: failing, log: () => {} })).catch((e) => e);
    assert.deepEqual([err.merged, /^[0-9a-f]{40}$/.test(err.sha)], [true, true]);
    const preview = calls.find((c) => c[1] === `${systemPrefix()}train/preview-verify.mjs`);
    assert.deepEqual(preview.slice(2), ['--branch', 'train/0.5.x', '--sha', out.targetSha, '--pr', '9']);
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

test("into a train branch: the car's own fragment, not another's", { skip: oneSide() }, async () => {
  const r = repo();
  try {
    r.g('checkout', '-qb', 'train/0.5.x');
    r.w('changelog.d/606.md', '- flags (#606)\n');
    r.g('add', '-A');
    r.g('commit', '-qm', 'a car before');
    r.g('push', '-q', 'origin', 'train/0.5.x');
    r.g('checkout', '-qb', 'feat/13-thing');
    r.g('rm', '-q', 'changelog.d/606.md');
    r.w('changelog.d/700.md', '- not mine\n');
    r.w('src/car.js', 'export const car = 13;\n');
    r.g('add', '-A');
    r.g('commit', '-qm', 'car 13');
    const { sh } = shIn(r.work, { headRefName: 'feat/13-thing' });
    await assert.rejects(inDir(r.work, () => releaseCar({ pr: 9, releaseDate: () => '2026-10-08', target: 'train/0.5.x', train: 7, sh, log: () => {} })), /brings its note as changelog\.d\/13\.md, and this one does not/);
    r.w('changelog.d/13.md', '- the thing (#13)\n');
    r.g('add', '-A');
    r.g('commit', '-qm', 'its note');
    const out = await inDir(r.work, () => releaseCar({ pr: 9, releaseDate: () => '2026-10-08', target: 'train/0.5.x', train: 7, sh, log: () => {} }));
    assert.equal(out.version, null);
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

test("into a train branch: the push goes to the PR's head branch, whatever the local branch is called", { skip: oneSide() }, async () => {
  const r = repo();
  try {
    r.g('checkout', '-qb', 'train/0.5.x');
    r.g('push', '-q', 'origin', 'train/0.5.x');
    r.g('checkout', '-qb', 'feat/13-thing');
    r.w('changelog.d/13.md', '- the thing (#13)\n');
    r.g('add', '-A');
    r.g('commit', '-qm', 'car 13');
    r.g('push', '-q', 'origin', 'feat/13-thing');
    r.g('checkout', '-qb', 'claude/13-elsewhere');
    r.w('src/car.js', 'export const car = 13;\n');
    r.g('add', '-A');
    r.g('commit', '-qm', 'a fix, not pushed yet');
    const remote = (ref) => r.g('ls-remote', 'origin', ref).split('\t')[0];
    const base = shIn(r.work, { headRefName: 'feat/13-thing', headOf: () => remote('refs/heads/feat/13-thing') });
    const sh = (cmd, args) => {
      if (cmd === 'gh' && args[1] === 'view' && args.includes('headRefName')) return 'feat/13-thing\n';
      if (cmd === 'gh' && args[1] === 'view' && args.includes('headRefOid')) return `${remote('refs/heads/feat/13-thing')}\n`;
      if (cmd === 'git' && args[0] === 'push') return execFileSync(cmd, args, { cwd: r.work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      return base.sh(cmd, args);
    };
    assert.match((await inDir(r.work, () => releaseCar({ pr: 13, target: 'train/0.5.x', train: 7, sh, headWaitMs: 0, log: () => {} })).catch((e) => e)).message, /^this checkout is at [0-9a-f]{12} \(claude\/13-elsewhere\), and PR #13's head is [0-9a-f]{12} \(feat\/13-thing\)/, 'an unpushed fix is not the reviewed head (#752)');
    r.g('push', '-q', 'origin', 'HEAD:refs/heads/feat/13-thing');
    const out = await inDir(r.work, () => releaseCar({ pr: 13, target: 'train/0.5.x', train: 7, sh, headWaitMs: 0, log: () => {} }));
    assert.equal(remote('refs/heads/feat/13-thing'), out.head, "the PR's branch is at the head that was tested");
    assert.equal(remote('refs/heads/claude/13-elsewhere'), '', 'no branch named for the local one');
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

test('the release day goes into the heading', () => {
  const text = CHANGELOG([entry('0.1.251', 'theirs')]);
  const placed = placeNotes(text, entry('0.1.251', 'ours'), '0.1.251', '0.1.252', changelogSection, withChangelog, '2026-10-09');
  assert.match(placed, /-->\n\n## 0\.1\.252 — 2026-10-09\n\n- ours\n/);
  assert.match(withChangelog(text, entry('0.1.252', 'x'), '0.1.252', '0.1.252'), /## 0\.1\.252 — 2026-10-08/);
  assert.equal(placeNotes(placed, entry('0.1.251', 'ours').replace('0.1.251', '0.1.252').replace('2026-10-08', '2026-10-09'), '0.1.252', '0.1.252', changelogSection, withChangelog, '2026-10-09'), placed);
});

test('the train line: train and manual releases', () => {
  assert.equal(nextVersion('0.5.0.0', '0.1.248.0'), '0.5.0.0');
  assert.equal(nextVersion('0.5.1.0', '0.5.0.3'), '0.5.1.0');
  assert.equal(nextVersion('0.5.1.0', '0.5.1.0'), '0.5.2.0');
  assert.equal(nextVersion('0.5.1.1', '0.5.1.0'), '0.5.1.1');
  assert.equal(nextVersion('0.5.1.1', '0.5.1.1'), '0.5.1.2');
  assert.equal(nextVersion('0.1.250.0', '0.5.0.0'), '0.5.0.1');
  assert.equal(retitle('v0.1.248.0 feat: x (#605)', '0.5.0.0'), 'v0.5.0.0 feat: x (#605)');
  assert.match(announcement({ pr: 9, version: '0.5.0.0', targetBranch: 'main', targetSha: 'abc', files: [] }), /as v0\.5\.0\.0; main is now abc\. Next free version: 0\.5\.0\.1 \(a manual release\), 0\.5\.1\.0 \(the next train\)\./);
});

test('only a release into main is announced, word for word; a car into a train branch is not', () => {
  for (const targetBranch of ['train/0.5.6', 'train/0.5.x', 'train/0.6.0']) assert.equal(announcement({ pr: 9, targetBranch, targetSha: 'abc', files: ['src/car.js'] }), null, targetBranch);
  assert.equal(announcement({ pr: 9, version: '0.5.6.0', targetBranch: 'train/0.5.6', targetSha: 'abc', files: [] }), null);
  assert.equal(
    announcement({ pr: 790, version: '0.5.6.0', targetBranch: 'main', targetSha: 'abc123', files: ['VERSION', 'CHANGELOG.md'] }),
    'Release announcement: PR #790 merged into main as v0.5.6.0; main is now abc123. Next free version: 0.5.6.1 (a manual release), 0.5.7.0 (the next train).\nFiles it touched (2): VERSION, CHANGELOG.md'
  );
  assert.equal(announcement({ pr: 9, version: '0.1.12.0', targetBranch: 'main', targetSha: 'abc', files: ['src/car.js'] }), 'Release announcement: PR #9 merged into main as v0.1.12.0; main is now abc. Next free version: 0.1.13.\nFiles it touched (1): src/car.js');
  for (const targetBranch of ['main', 'train', 'train/', 'trainee', 'retrain/0.5.6']) assert.match(announcement({ pr: 9, version: '0.5.6.1', targetBranch, targetSha: 'abc', files: [] }), /^Release announcement: PR #9 merged into /, targetBranch);
});

// protects: a free version is kept, a taken one moves on, a title is retitled, notes go on top once
test('versions, titles and notes', () => {
  assert.equal(nextVersion('0.1.12.0', '0.1.11.0'), '0.1.12.0');
  assert.equal(nextVersion('0.1.11.0', '0.1.11.0'), '0.1.12.0');
  assert.equal(nextVersion('0.1.11.0', '0.1.13.0'), '0.1.14.0');
  assert.equal(retitle('v0.1.11.0 feat: x (#9)', '0.1.12'), 'v0.1.12.0 feat: x (#9)');
  assert.equal(retitle('feat: x', '0.1.12'), 'v0.1.12.0 feat: x');
  const text = CHANGELOG([entry('0.1.11', 'theirs')]);
  const once = placeNotes(text, entry('0.1.12', 'ours'), '0.1.12', '0.1.12', changelogSection, withChangelog);
  assert.equal(placeNotes(once, entry('0.1.12', 'ours'), '0.1.12', '0.1.12', changelogSection, withChangelog), once, 'a re-run changes nothing');
  assert.match(withWhatsNew(WHATSNEW([wn('0.1.11', 'Theirs.')]), wn('0.1.11', 'Ours.'), '0.1.11', '0.1.12'), /-->\n\n## 0\.1\.12\n\nOurs\.\n\n## 0\.1\.11/);
});

test('one release at a time: the lock, its holder, and its release on failure', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-home-'));
  try {
    const lock = targetLock(REPO, 'train/0.5.x', home);
    const queue = (...more) => spawnSync(process.execPath, [QUEUE, '--pr', '42', '--target', 'train/0.5.x', '--dry-run', ...more], { env: { ...process.env, HOME: home }, encoding: 'utf8', cwd: home });
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    fs.writeFileSync(`${lock}.json`, JSON.stringify({ pr: 41, cwd: '/x/acme-wt-41', since: '2026-10-08T21:00:00Z' }));
    const fd = tryHold(lock);
    assert.notEqual(fd, null);
    const waited = queue('--wait', '1');
    assert.match(waited.stdout, /release lock \(train\/0\.5\.x of [^)]*\) is held by PR #41 \(\/x\/acme-wt-41\) since 2026-10-08T21:00:00Z/);
    assert.match(waited.stdout, /was not free in time; nothing was released/);
    assert.equal(waited.status, 75);
    fs.closeSync(fd);
    const failed = queue();
    assert.notEqual(failed.status, 0);
    assert.deepEqual([probe(lock), probe(releaseLock(stateRoot(home)))], [true, true], 'both locks are free');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('a new line kept, a dirty tree refused, a moved target stopped, a merged car said so', async () => {
  assert.equal(nextVersion('0.2.0.0', '0.1.243.0'), '0.2.0.0');
  assert.equal(nextVersion('0.1.5.0', '0.2.3.0'), '0.2.4.0');
  const r = race();
  try {
    fs.writeFileSync(path.join(r.work, 'scratch.txt'), 'notes\n');
    const { sh } = shIn(r.work);
    await assert.rejects(inDir(r.work, () => releaseCar({ pr: 9, releaseDate: () => '2026-10-08', sh, log: () => {} })), /uncommitted changes/);
    fs.rmSync(path.join(r.work, 'scratch.txt'));
    let moved = false;
    const base = shIn(r.work);
    const drifting = (cmd, args) => {
      if (cmd === `${systemPrefix()}ci/cloud-test.sh`) moved = true;
      if (moved && cmd === 'git' && args[0] === 'rev-parse' && args[1] === 'origin/main') return 'f'.repeat(40);
      return base.sh(cmd, args);
    };
    await assert.rejects(inDir(r.work, () => releaseCar({ pr: 9, releaseDate: () => '2026-10-08', sh: drifting, log: () => {} })), /push and merge: origin\/main moved during the release/);
    assert.equal(base.calls.some((c) => c[0] === 'gh' && c[2] === 'merge'), false);
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
  const s = race();
  try {
    const base = shIn(s.work);
    const failingVerify = (cmd, args) => {
      if (cmd === 'node' && args[0] === `${systemPrefix()}quality/prod-verify.mjs`) throw new Error('NOT LIVE');
      return base.sh(cmd, args);
    };
    const err = await inDir(s.work, () => releaseCar({ pr: 9, releaseDate: () => '2026-10-08', sh: failingVerify, log: () => {} })).catch((e) => e);
    assert.match(err.message, /production serves the release: NOT LIVE/);
    assert.equal(err.merged, true);
    assert.equal(err.version, '0.1.12.0');
  } finally {
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

test('a car that never bumped its version is refused, not given old notes', async () => {
  const r = repo();
  try {
    r.g('checkout', '-qb', 'car');
    r.w('src/car.js', 'export const car = 1;\n');
    r.g('add', '-A');
    r.g('commit', '-qm', 'car, no bump');
    const { sh, calls } = shIn(r.work);
    await assert.rejects(inDir(r.work, () => releaseCar({ pr: 9, releaseDate: () => '2026-10-08', sh, log: () => {} })), /take the next free version: the car's VERSION \(0\.1\.10\.0\) is not above the one it branched from \(0\.1\.10\.0\)/);
    assert.equal(calls.some((c) => c[0] === 'gh' && !c.includes(PR_HEAD_FIELDS)), false, "no gh call but the start's read");
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

test('a merge issued but not confirmed is said to be issued', async () => {
  const r = race();
  try {
    const base = shIn(r.work);
    const queued = (cmd, args) => (cmd === 'gh' && args[1] === 'view' && args.includes('state') ? 'OPEN\n' : base.sh(cmd, args));
    const err = await inDir(r.work, () => releaseCar({ pr: 9, releaseDate: () => '2026-10-08', sh: queued, log: () => {} })).catch((e) => e);
    assert.match(err.message, /confirm the merge: the merge was requested and PR #9 is OPEN/);
    assert.equal(err.merged, 'issued');
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

test("a conflicted release file keeps the car's other edits", async () => {
  const r = repo();
  try {
    const pkg = (v, deps) => `{\n  "name": "app",\n  "version": "${v}",\n  "private": true,\n  "dependencies": {\n${deps.map((d) => `    "${d}": "1"`).join(',\n')}\n  }\n}\n`;
    r.w('apps/web/package.json', pkg('0.1.10', ['a']));
    r.w('CHANGELOG.md', CHANGELOG([entry('0.1.10', 'ten'), entry('0.1.9', 'nine, with a typo')]));
    r.g('add', '-A');
    r.g('commit', '-qm', 'base deps');
    r.g('push', '-q', 'origin', 'main');
    r.g('checkout', '-qb', 'car');
    r.w('VERSION', '0.1.11.0\n');
    r.w('apps/web/package.json', pkg('0.1.11', ['a', 'b']));
    r.w('CHANGELOG.md', CHANGELOG([entry('0.1.11', 'ours'), entry('0.1.10', 'ten'), entry('0.1.9', 'nine, corrected')]));
    r.w('apps/web/src/content/release-notes.md', WHATSNEW([wn('0.1.11', 'Ours.'), wn('0.1.10', 'Ten.')]));
    r.g('add', '-A');
    r.g('commit', '-qm', 'car');
    r.g('checkout', '-q', 'main');
    r.w('VERSION', '0.1.11.0\n');
    r.w('apps/web/package.json', pkg('0.1.11', ['a']));
    r.w('CHANGELOG.md', CHANGELOG([entry('0.1.11', 'theirs'), entry('0.1.10', 'ten'), entry('0.1.9', 'nine, with a typo')]));
    r.w('apps/web/src/content/release-notes.md', WHATSNEW([wn('0.1.11', 'Theirs.'), wn('0.1.10', 'Ten.')]));
    r.g('add', '-A');
    r.g('commit', '-qm', 'other car');
    r.g('push', '-q', 'origin', 'main');
    r.g('checkout', '-q', 'car');
    const { sh } = shIn(r.work);
    const out = await inDir(r.work, () => releaseCar({ pr: 9, releaseDate: () => '2026-10-08', sh, log: () => {} }));
    assert.equal(out.version, '0.1.12.0');
    const read = (f) => fs.readFileSync(path.join(r.work, f), 'utf8');
    assert.equal(read('apps/web/package.json'), pkg('0.1.12', ['a', 'b']), 'the dependency the car added is kept');
    assert.match(read('CHANGELOG.md'), /nine, corrected/, 'the car\'s fix to an older note is kept');
    assert.equal(changelogSection(read('CHANGELOG.md'), '0.1.12'), entry('0.1.12', 'ours'));
    assert.equal(changelogSection(read('CHANGELOG.md'), '0.1.11'), entry('0.1.11', 'theirs'));
    assert.doesNotMatch(read('CHANGELOG.md'), /<<<<<<<|>>>>>>>/);
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

test('conflict blocks resolve to the target, in both styles', async () => {
  const { resolveToTarget, hasConflictMarkers } = await import('../../train/release-queue.mjs');
  const merge = 'a\n<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> origin/main\nb';
  const diff3 = 'a\n<<<<<<< HEAD\nours\n||||||| merged common ancestors\nbase\n=======\ntheirs\n>>>>>>> origin/main\nb';
  assert.equal(resolveToTarget(merge), 'a\ntheirs\nb');
  assert.equal(resolveToTarget(diff3), 'a\ntheirs\nb');
  assert.equal(hasConflictMarkers('a\nb'), false);
  assert.throws(() => resolveToTarget('a\n<<<<<<< HEAD\nours'), /unterminated/);
});

test('a merge whose answer was lost', async () => {
  const r = race();
  try {
    const { sh: base, calls } = shIn(r.work);
    let stateReadable = true;
    const sh = (cmd, args, opts) => {
      if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'merge') throw new Error('HTTP 502');
      if (cmd === 'gh' && args[1] === 'view' && args.includes('state') && !stateReadable) throw new Error('HTTP 502');
      if (cmd === 'gh' && args[1] === 'view' && args.includes('mergeCommit')) return `${'a'.repeat(40)}\n`;
      return base(cmd, args, opts);
    };
    const out = await inDir(r.work, () => releaseCar({ pr: 9, releaseDate: () => '2026-10-08', sh, log: () => {} }));
    assert.equal(out.targetSha, 'a'.repeat(40), "this PR's own merge commit");
    assert.ok(calls.some((c) => c[1] === `${systemPrefix()}quality/prod-verify.mjs`), 'went on to production');
    stateReadable = false;
    const again = race();
    try {
      const againSh = shIn(again.work).sh;
      const err = await inDir(again.work, () => releaseCar({ pr: 9, releaseDate: () => '2026-10-08', sh: (c, a, o) => (c === 'gh' && a[0] === 'pr' && a[1] === 'merge' ? (() => { throw new Error('HTTP 502'); })() : c === 'gh' && a[1] === 'view' && a.includes('state') ? (() => { throw new Error('HTTP 502'); })() : againSh(c, a, o)), log: () => {} })).catch((e) => e);
      assert.equal(err.merged, 'issued');
    } finally {
      fs.rmSync(again.dir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

test('a merge stopped at its time limit is said to be issued', async () => {
  const r = race();
  try {
    const { sh: base } = shIn(r.work);
    const sh = (cmd, args, opts) => {
      if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'merge') throw Object.assign(new Error('gh pr merge did not finish within 180 s and was stopped'), { timedOut: true });
      if (cmd === 'gh' && args[1] === 'view' && args.includes('state')) return 'OPEN\n';
      return base(cmd, args, opts);
    };
    const err = await inDir(r.work, () => releaseCar({ pr: 9, releaseDate: () => '2026-10-08', sh, log: () => {} })).catch((e) => e);
    assert.equal(err.merged, 'issued');
    assert.match(err.message, /did not finish within 180 s.*PR #9 reads OPEN/);
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

const passedRun = (commit, more = {}) => ({ source: 'journal', run: `2026-10-27T10-00-00Z_feat-9-car_${commit}_abcdef`, commit, verdict: 'PASSED', exit: 0, dirty: false, coverage: false, report: 'https://storage.cloud.google.com/b/r/report.html', ...more });
const cloudRuns = (calls) => calls.filter((c) => c[0] === `${systemPrefix()}ci/cloud-test.sh`);

test('into a train branch: a no-op merge on a head that already passed skips the cloud run, nothing else does', { skip: oneSide() }, async () => {
  const opts = { pr: 9, releaseDate: () => '2026-10-08', target: 'train/0.5.x', train: 7 };
  const r = trainCar();
  try {
    const { sh, calls } = shIn(r.work);
    const said = [];
    const events = [];
    const asked = [];
    const lastRun = async (branch) => (asked.push(branch), passedRun(r.short));
    const out = await inDir(r.work, () => releaseCar({ ...opts, sh, log: (l) => said.push(l), lastRun, recordImpl: async (t) => events.push(...t.car_events) }));
    const line = `tests: skipped, run ${passedRun(r.short).run} already passed on ${r.head.slice(0, 8)}`;
    assert.deepEqual(asked, ['feat/9-car']);
    assert.equal(cloudRuns(calls).length, 0, 'no second run');
    assert.equal(out.head, r.head, 'the merge changed nothing');
    assert.deepEqual(out.testsSkipped, { run: passedRun(r.short).run, sha: r.head, line });
    assert.ok(said.some((l) => l.startsWith(`== ${line} `)));
    assert.ok(calls.some((c) => c[0] === 'gh' && c[2] === 'merge'), 'merged');
    assert.deepEqual(events.map((e) => [e.event_id, e.stage, e.pr, e.head, e.source]), [[`9:tests_skipped:${r.head}`, 'tests_skipped', 9, r.head, 'release-queue']]);
    assert.deepEqual(rideBars(events).map((b) => [b.name, b.milestone]), [['tests skipped, already passed', true]], 'the ride shows it');

    for (const [why, run] of [
      ['failed', passedRun(r.short, { verdict: 'FAILED', exit: 1 })],
      ['exit unknown', passedRun(r.short, { exit: null })],
      ['dirty', passedRun(r.short, { dirty: true })],
      ['coverage build', passedRun(r.short, { coverage: true })],
      ['another commit', passedRun('0123abcd')],
      ['no run', null],
    ]) {
      const t = shIn(r.work);
      const again = await inDir(r.work, () => releaseCar({ ...opts, sh: t.sh, log: () => {}, lastRun: async () => run, recordImpl: async () => assert.fail(why) }));
      assert.equal(cloudRuns(t.calls).length, 1, why);
      assert.equal(again.testsSkipped, null, why);
    }
    const t = shIn(r.work);
    await inDir(r.work, () => releaseCar({ ...opts, sh: t.sh, log: () => {}, lastRun: async () => { throw new Error('journal down'); } }));
    assert.equal(cloudRuns(t.calls).length, 1);
    const d = shIn(r.work);
    await inDir(r.work, () => releaseCar({ ...opts, dryRun: true, sh: d.sh, log: () => {}, lastRun: async () => assert.fail('a dry run asks nothing') }));
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }

  const m = trainCar({ moved: true });
  try {
    const { sh, calls } = shIn(m.work);
    const out = await inDir(m.work, () => releaseCar({ ...opts, sh, log: () => {}, lastRun: async () => passedRun(m.short), recordImpl: async () => assert.fail('nothing skipped') }));
    assert.notEqual(out.head, m.head);
    assert.deepEqual(cloudRuns(calls), [[`${systemPrefix()}ci/cloud-test.sh`, 'release-queue']]);
    assert.equal(out.testsSkipped, null);
  } finally {
    fs.rmSync(m.dir, { recursive: true, force: true });
  }
});

test('into main the tests always run; the short commit names exactly the head', async () => {
  const head = 'abcdef0123456789abcdef0123456789abcdef01';
  const sh = (cmd, args) => (args[0] === 'branch' ? 'feat/9-car\n' : `${head}\n`);
  const run = passedRun('abcdef01');
  assert.equal(await passedBefore({ sh, target: 'main', head, carHead: head, lastRun: async () => assert.fail('never asked for main') }), null);
  assert.equal((await passedBefore({ sh, target: 'train/0.5.x', head, carHead: head, lastRun: async () => run }))?.run, run.run);
  assert.equal(await passedBefore({ sh, target: 'train/0.5.x', head, carHead: 'f'.repeat(40), lastRun: async () => run }), null, 'the merge changed the head');
  assert.equal(await passedBefore({ sh: (c, a) => (a[0] === 'branch' ? 'feat/9-car\n' : `${'1'.repeat(40)}\n`), target: 'train/0.5.x', head, carHead: head, lastRun: async () => run }), null, 'the short commit names another object');
  const ambiguous = (c, a) => {
    if (a[0] === 'branch') return 'feat/9-car\n';
    throw new Error('short object ID abcdef01 is ambiguous');
  };
  assert.equal(await passedBefore({ sh: ambiguous, target: 'train/0.5.x', head, carHead: head, lastRun: async () => run }), null, 'an ambiguous one');
  assert.equal(await passedBefore({ sh, target: 'train/0.5.x', head, carHead: head }), null, 'no reader, no skip');
  assert.equal(passedOnHead(passedRun('abcdef0'), head), true);
  assert.equal(passedOnHead(passedRun('abcdef'), head), false, 'too short to name a commit');
  assert.equal(passedOnHead(passedRun('abcdef01-dirty'), head), false);
  assert.match(fs.readFileSync(QUEUE, 'utf8'), /releaseCar\(\{[^\n]*sh: realSh, lastRun: carLastRun \}\)/, 'the CLI passes the real reader');
});

test("the car's last run: the newer of the journal and the run's own record", async () => {
  const older = { run_id: '2026-10-27T09-00-00Z_feat-9-car_abcdef01_aaaaaa', commit: 'abcdef01', verdict: 'PASSED', exit_code: '0', dirty: 'false', coverage_build: 'false', report_url: 'https://x/r' };
  const newer = { run: '2026-10-27T10-00-00Z_feat-9-car_abcdef01_bbbbbb', commit: 'abcdef01', verdict: 'FAILED', exit: 1 };
  const seen = [];
  const queryImpl = async (sql, o) => (seen.push([sql, o.params]), [older]);
  const both = await carLastRun('feat/9-car', { queryImpl, token: () => 't', readCache: (f) => (assert.equal(f, cloudRunCache('feat/9-car')), newer) });
  assert.deepEqual([both.source, both.run, both.verdict, both.exit], ['report', newer.run, 'FAILED', 1]);
  assert.match(seen[0][0], /FROM `\{\{project\}\}\.\{\{dataset\}\}\.test_runs_latest` WHERE branch = @branch AND NOT IFNULL\(coverage_build, FALSE\) AND repo = '\{\{repo\}\}' ORDER BY started_at DESC LIMIT 1/);
  assert.deepEqual(seen[0][1], { branch: 'feat/9-car' });
  const journal = await carLastRun('feat/9-car', { queryImpl, token: () => 't', readCache: () => ({ ...newer, run: '2026-10-26T10-00-00Z_x' }) });
  assert.deepEqual([journal.source, journal.exit, journal.dirty, journal.coverage], ['journal', 0, false, false]);
  const down = await carLastRun('feat/9-car', {
    queryImpl: async () => {
      throw new Error('no token');
    },
    token: () => 't',
    readCache: () => ({ ...newer, commit: 'abcdef01-dirty', verdict: 'PASSED', exit: 0 }),
  });
  assert.deepEqual([down.source, down.dirty], ['report', true]);
  assert.equal(await carLastRun('feat/9-car', { queryImpl: async () => [], token: () => 't', readCache: () => null }), null);
});

test('into a train branch: a car whose reviews do not let it merge is held at start, nothing merged', { skip: oneSide() }, async () => {
  const opts = { pr: 9, releaseDate: () => '2026-10-08', target: 'train/0.5.x', train: 7, lastRun: async () => null };
  const sonnet = (head, findings = []) => ({ head, sonnet: { ran: true, gate: 'PASS' }, findings });
  const finding = (verdict, severity = 'P1', id = 'S1') => ({ id, kind: 'kept', severity, verdict });
  const A = 'a'.repeat(40);
  const B = 'b'.repeat(40);
  const r = trainCar({ moved: true });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-reviews-'));
  const file = roundsFile(9, dir);
  const reviews = (o) => checkReviews({ ...o, file, lastRound: () => 2, evidence: async () => null });
  try {
    for (const [why, rounds, said] of [
      ['no rounds file', null, /no review is recorded for PR #9 on this machine .*rounds-9\.json\): run car-report first/],
      ['Gemini alone', [{ head: r.head, gemini: { ran: true, gate: 'PASS' }, findings: [] }], /no counted round/],
      ['a pending verdict', [sonnet(r.head, [finding('pending', 'P2', 'S3')])], /a finding waits for its verdict: R1S3/],
      ['a real P1 in round 1', [sonnet(r.head, [finding('real')])], /round 1 has a verified real blocking finding: R1S1; its fix is reviewed in round 2/],
    ]) {
      fs.rmSync(file, { force: true });
      if (rounds) fs.writeFileSync(file, JSON.stringify(rounds));
      for (const dryRun of [false, true]) {
        const { sh, calls } = shIn(r.work);
        const err = await inDir(r.work, () => releaseCar({ ...opts, dryRun, sh, reviews, log: () => {} })).catch((e) => e);
        assert.match(String(err?.message), said, `${why}, dry run ${dryRun}`);
        assert.equal(err.step, 'start', why);
        assert.equal(r.g('rev-parse', 'HEAD').trim(), r.head, `${why}: nothing merged`);
        assert.ok(!calls.some((c) => (c[0] === 'git' && ['merge', 'push'].includes(c[1])) || c[0] === `${systemPrefix()}ci/cloud-test.sh` || (c[0] === 'gh' && c[2] === 'merge')), why);
      }
    }
    for (const [why, rounds] of [
      ['a clean Sonnet round', [sonnet(r.head)]],
      ["the last round's P1 verified fixed at the head", [sonnet(A, [finding('real', 'P2')]), sonnet(B, [{ ...finding('real'), fixed: { head: r.head, by: { host: 'claude-code', session: 'v' } } }])]],
    ]) {
      fs.writeFileSync(file, JSON.stringify(rounds));
      const { sh, calls } = shIn(r.work);
      await inDir(r.work, () => releaseCar({ ...opts, sh, reviews, log: () => {} }));
      assert.ok(calls.some((c) => c[0] === 'gh' && c[2] === 'merge'), why);
      r.g('reset', '-q', '--hard', r.head);
    }
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.match(fs.readFileSync(QUEUE, 'utf8'), /releaseCar\(\{[^\n]*reviews: checkReviews,[^\n]*\}\)/, 'the CLI passes the real check');
});
test("the queue's review check: the rounds car-report keeps, and nothing else", async () => {
  assert.equal(roundsFile(9, '/r'), '/r/rounds-9.json');
  assert.equal(path.dirname(roundsFile(9)), reviewsDir());
  const lastRound = () => assert.fail('no rounds, nothing to judge');
  for (const read of [() => null, () => ({ rounds: [] }), () => 'x']) assert.match(reviewsRefusal({ pr: 9, head: 'h', file: '/r/rounds-9.json', read, lastRound }), /no review is recorded for PR #9 on this machine \(\/r\/rounds-9\.json\)/);
  const clean = [{ head: 'h', sonnet: { ran: true, gate: 'PASS' }, findings: [] }];
  assert.equal(reviewsRefusal({ pr: 9, head: 'h', read: () => clean, lastRound: () => 2 }), null);
  const evidence = async () => null;
  await assert.doesNotReject(checkReviews({ pr: 9, head: 'h', read: () => clean, lastRound: () => 2, evidence }));
  await assert.rejects(checkReviews({ pr: 9, head: 'h', read: () => [], lastRound: () => 2, evidence: () => assert.fail('the reviews hold first') }), (e) => e.step === 'start' && /the reviews of PR #9 do not let it merge: no counted round/.test(e.message));
  await assert.rejects(checkReviews({ pr: 9, head: 'h', read: () => clean, lastRound: () => 2, evidence: async (o) => (assert.deepEqual(o.rounds, clean), 'the journal lacks R1S1') }), (e) => e.step === 'start' && e.message === 'the journal lacks R1S1');
});

// protects: the queue merging past a held evidence check, failing the train on it, or never taking the car again once it holds
test('#1508 into a train branch the queue awaits the evidence check at start: the earlier schema holds, the next run after the install merges', async () => {
  const opts = { pr: 9, releaseDate: () => '2026-10-08', target: 'train/0.5.x', train: 7, lastRun: async () => null };
  const car = trainCar({ moved: true });
  if (oneSide()) car.w('changelog.d/9.md', '**Change:** feature\n\n- **A car.** It does a thing (#9).\n');
  if (oneSide()) car.g('commit', '-qam', 'its kind, where the system is the root (#1747)');
  const r = { ...car, head: car.g('rev-parse', 'HEAD').trim() };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-evidence-'));
  const file = roundsFile(9, dir);
  fs.writeFileSync(file, JSON.stringify([{ head: r.head, sonnet: { ran: true, gate: 'PASS' }, findings: [] }]));
  const db = readyJournal(openDatabase(':memory:'));
  const seen = [];
  const read = (at, o) => evidenceOf(at, { ...o, queryImpl: async (sql) => query(sql, { db }), token: () => 't' });
  const evidence = async (o) => (seen.push(o), evidenceRefusal({ ...o, read, env: { RT_QUALITY_OFF: '' } }));
  const reviews = (o) => checkReviews({ ...o, file, lastRound: () => 2, evidence });
  try {
    db.exec('DROP VIEW car_proofs_latest; DROP TABLE car_proofs');
    const { sh, calls } = shIn(r.work);
    const err = await inDir(r.work, () => releaseCar({ ...opts, sh, reviews, log: () => {} })).catch((e) => e);
    assert.equal(err.step, 'start');
    assert.match(err.message, /no readable car_proofs_latest .*journal-install\.mjs --tables, then --views car_proofs_latest/);
    assert.equal(r.g('rev-parse', 'HEAD').trim(), r.head, 'nothing merged');
    assert.ok(!calls.some((c) => (c[0] === 'git' && ['merge', 'push'].includes(c[1])) || (c[0] === 'gh' && c[2] === 'merge')));
    assert.deepEqual([seen[0].head, seen[0].base, seen[0].changed.sort()], [r.head, r.g('merge-base', r.head, 'origin/train/0.5.x').trim(), ['changelog.d/9.md', 'src/car.js']]);
    readyJournal(db);
    const again = shIn(r.work);
    await inDir(r.work, () => releaseCar({ ...opts, sh: again.sh, reviews, log: () => {} }));
    assert.ok(again.calls.some((c) => c[0] === 'gh' && c[2] === 'merge'), 'the next run merges');
  } finally {
    db.close();
    fs.rmSync(r.dir, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: a car merging past its Done-when IDs, the check run before the reviews, or a release into main checked
test('#1510 into a train branch the queue checks the Done-when IDs after the reviews: a refusal holds at start, nothing merged', async () => {
  const opts = { pr: 9, releaseDate: () => '2026-10-08', target: 'train/0.5.x', train: 7, lastRun: async () => null };
  const car = trainCar({ moved: true });
  if (oneSide()) car.w('changelog.d/9.md', '**Change:** feature\n\n- **A car.** It does a thing (#9).\n');
  if (oneSide()) car.g('commit', '-qam', 'its kind, where the system is the root (#1747)');
  const r = { ...car, head: car.g('rev-parse', 'HEAD').trim() };
  const seen = [];
  const reviews = async () => seen.push('reviews');
  const refusing = async (o) => {
    seen.push(['doneIds', o.car, o.train, o.head]);
    throw Object.assign(new Error("#9's Done-when IDs are not held: [9-a3f9c2] is marked test and no test cites it"), { step: 'start' });
  };
  try {
    for (const dryRun of [false, true]) {
      seen.length = 0;
      const { sh, calls } = shIn(r.work);
      const err = await inDir(r.work, () => releaseCar({ ...opts, dryRun, sh, reviews, doneIds: refusing, log: () => {} })).catch((e) => e);
      assert.deepEqual([err?.step, seen], ['start', ['reviews', ['doneIds', 9, 7, r.head]]], `dry run ${dryRun}`);
      assert.match(err.message, /\[9-a3f9c2\] is marked test and no test cites it/);
      assert.equal(r.g('rev-parse', 'HEAD').trim(), r.head, 'nothing merged');
      assert.ok(!calls.some((c) => (c[0] === 'git' && ['merge', 'push'].includes(c[1])) || c[0] === `${systemPrefix()}ci/cloud-test.sh` || (c[0] === 'gh' && c[2] === 'merge')));
    }
    const lines = [];
    const off = (o) => checkDoneIds({ ...o, env: { RT_QUALITY_OFF: '1' }, rows: () => assert.fail('no journal is read'), log: (l) => lines.push(l) });
    const { sh, calls } = shIn(r.work);
    await inDir(r.work, () => releaseCar({ ...opts, sh, reviews, doneIds: off, log: () => {} }));
    assert.ok(calls.some((c) => c[0] === 'gh' && c[2] === 'merge'), 'recording off: the car merges with no journal');
    assert.deepEqual(lines, ['== the Done-when IDs check is off: RT_QUALITY_OFF=1 writes no row, so none is read (#1510)']);
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
  const main = race();
  try {
    await inDir(main.work, () => releaseCar({ pr: 9, releaseDate: () => '2026-10-08', sh: shIn(main.work).sh, doneIds: () => assert.fail('a release into main is not checked'), log: () => {} }));
  } finally {
    fs.rmSync(main.dir, { recursive: true, force: true });
  }
  assert.match(fs.readFileSync(QUEUE, 'utf8'), /releaseCar\(\{[^\n]*reviews: checkReviews, doneIds: checkDoneIds,[^\n]*\}\)/, 'the CLI passes the real check');
});

test('#1736: the queue reads gh through the wrapper: REST when GraphQL is blocked, one back-off only', () => {
  const LIMIT = 'gh: API rate limit exceeded for user ID 1.';
  const limited = () => Object.assign(new Error('Command failed'), { stderr: LIMIT });
  const calls = [];
  const exec = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    if (args[0] !== 'api') throw limited();
    return JSON.stringify({ state: 'closed', merged_at: '2026-10-29T10:00:00Z' });
  };
  const logged = [];
  const sh = liveSh({ exec, sleep: () => assert.fail('no wait: REST answered'), log: (l) => logged.push(l) });
  assert.equal(sh('gh', ['pr', 'view', '9', '--json', 'state', '--jq', '.state']), 'MERGED');
  assert.deepEqual(calls[1].args, ['api', 'repos/{owner}/{repo}/pulls/9']);
  assert.ok(calls.every((c) => c.cmd === 'gh' && c.opts.timeout === CALL_LIMIT_MS.gh && c.opts.killSignal === KILL_SIGNAL), 'every call with the queue limit and signal');
  assert.deepEqual(logged, []);

  const realNow = Date.now;
  let t = realNow();
  const slept = [];
  try {
    Date.now = () => t;
    const blocked = liveSh({
      exec: () => {
        throw limited();
      },
      sleep: (ms) => {
        slept.push(ms);
        t += ms;
      },
      log: (l) => logged.push(l),
    });
    assert.throws(() => blocked('gh', ['pr', 'view', '9', '--json', 'state', '--jq', '.state']), (e) => e.final === true && /rate limit/.test(e.stderr));
  } finally {
    Date.now = realNow;
  }
  assert.ok(slept.length > 0, 'the wrapper waited');
  assert.deepEqual(logged, [], 'the queue did not try again');
});

test('#1961: a rate-limited merge is made once and stops the queue; a read still waits', async () => {
  const LIMIT = 'gh: API rate limit exceeded for user ID 1.';
  const limited = () => Object.assign(new Error('Command failed'), { stderr: LIMIT });
  const r = race();
  try {
    const { sh: base } = shIn(r.work);
    const slept = [];
    const made = [];
    const live = liveSh({
      exec: (cmd, args) => {
        made.push(args.slice(0, 2).join(' '));
        if (args[1] === 'merge' || args[1] === 'comment' || /\/pulls\/9\b/.test(args[1])) throw limited();
        if (args[0] === 'api' && args.includes('POST')) return 'https://github.com/o/r/pull/9#issuecomment-1\n';
        return args[1] === 'view' && args.includes('state') ? 'OPEN\n' : base(cmd, args);
      },
      // A wait ends the call here: the wrapper's own schedule would otherwise retry the merge for 35 minutes.
      sleep: (ms) => {
        slept.push(ms);
        throw new Error('the wrapper waited');
      },
      log: () => assert.fail('the queue tries nothing again'),
    });
    const sh = (cmd, args, opts) => (cmd === 'gh' ? live(cmd, args, opts) : base(cmd, args, opts));
    const err = await inDir(r.work, () => releaseCar({ pr: 9, releaseDate: () => '2026-10-08', sh, log: () => {} })).catch((e) => e);
    assert.equal(err?.step, 'push and merge', 'the queue stopped at the merge, with its error');
    assert.equal(err.merged, false, 'the PR reads OPEN: nothing was merged');
    assert.equal(made.filter((m) => m === 'pr merge').length, 1, 'the merge was made exactly once');
    assert.equal(made.at(-1), 'pr view', "then the PR's state was read");
    assert.deepEqual(slept, [], 'no wait before or after the merge');
    // Any other call the queue does not repeat: once, and over REST only because GitHub refused it, so nothing landed (#2289).
    made.length = 0;
    assert.equal(live('gh', ['pr', 'comment', '9', '--body', 'x']), 'https://github.com/o/r/pull/9#issuecomment-1');
    assert.deepEqual(made, ['pr comment', 'api --method'], 'once over gh, once over REST');
    assert.deepEqual(slept, []);
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
  // A read is safe to repeat: with its twin refused too (#2292), the wrapper still waits its schedule and tries again.
  let tries = 0;
  const slept = [];
  const read = liveSh({
    exec: () => {
      tries += 1;
      if (tries <= 2) throw limited();
      return '[]';
    },
    sleep: (ms) => slept.push(ms),
    log: () => assert.fail('the wrapper answered; the queue tries nothing again'),
  });
  assert.equal(read('gh', ['pr', 'list', '--json', 'number']), '[]');
  assert.equal(tries, 3);
  assert.deepEqual(slept, [30_000]);
});

const COPY_RELEASE = Object.freeze({
  version: 'VERSION',
  manifest: 'apps/web/package.json',
  changelog: 'CHANGELOG.md',
  client: 'apps/web/src/content/release-notes.md',
  generate: ['node', 'apps/web/scripts/stamp.mjs'],
  generated: 'apps/web/src/utils/changelog.generated.json',
  list: ['VERSION', 'apps/web/package.json', 'apps/web/src/utils/changelog.generated.json', 'CHANGELOG.md', 'apps/web/src/content/release-notes.md'],
});
const COPY_FILES = ['rational-trains.copy', 'rational-trains/VERSION'];
const copyStart = () => ({ copyUpdate: { version: '0.3.0', files: COPY_FILES, prefix: 'rational-trains/' }, carVersion: null });

/** A copy update on a product whose notes generator writes what main does not hold; `outside` adds a file the start check never saw. */
function copyCar({ outside = false } = {}) {
  const r = repo();
  r.w('apps/web/scripts/stamp.mjs', "import fs from 'node:fs';\nfs.writeFileSync('apps/web/src/utils/changelog.generated.json', '[\"stamped\"]\\n');\n");
  r.w('rational-trains/VERSION', '0.1.0\n');
  r.g('add', '-A');
  r.g('commit', '-qm', 'copy 0.1.0');
  r.g('push', '-q', 'origin', 'main');
  r.g('checkout', '-qb', 'car');
  r.w('rational-trains/VERSION', '0.3.0\n');
  r.w('rational-trains.copy', 'record\n');
  if (outside) r.w('src/feature.js', 'export const f = 1;\n');
  r.g('add', '-A');
  r.g('commit', '-qm', 'copy 0.3.0');
  return r;
}

// protects: #599 a copy update that merges the product's regenerated notes, a release artefact with no version
test('#599 a copy update runs no notes generator: what merges is the copy alone', async () => {
  const r = copyCar();
  try {
    const { sh, calls } = shIn(r.work);
    const out = await inDir(r.work, () => releaseCar({ pr: 9, sh, log: () => {}, release: COPY_RELEASE, mainStartImpl: copyStart }));
    assert.deepEqual(out.files.sort(), COPY_FILES);
    assert.equal(out.version, null);
    assert.ok(!calls.some((c) => c[0] === 'node' && c[1] === 'apps/web/scripts/stamp.mjs'), 'the generator never ran');
    assert.equal(fs.readFileSync(path.join(r.work, COPY_RELEASE.generated), 'utf8'), '["0.1.10"]\n');
    assert.ok(calls.some((c) => c[0] === 'node' && c[1] === `${systemPrefix()}quality/prod-verify.mjs` && c[2] === '--copy-update'));
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

// protects: #599 a copy update whose tree gained a file outside the copy after its start check, merged without a version
test('#599 a copy update whose final diff leaves the copy stops before the push, nothing merged', async () => {
  const r = copyCar({ outside: true });
  try {
    const { sh, calls } = shIn(r.work);
    const err = await inDir(r.work, () => releaseCar({ pr: 9, sh, log: () => {}, release: COPY_RELEASE, mainStartImpl: copyStart })).catch((e) => e);
    assert.match(String(err?.message), /outside the copy: src\/feature\.js/);
    assert.equal(err.merged, false);
    assert.ok(!calls.some((c) => c[0] === 'git' && c[1] === 'push'), 'nothing pushed');
    assert.ok(!calls.some((c) => c[0] === 'gh' && c[2] === 'merge'), 'nothing merged');
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

// protects: #599 a merged copy update whose target read failed, told to finish with prod-verify --version <v>
test('#599 a copy update merged and then unable to read its target is finished by the copy verification', async () => {
  const r = copyCar();
  try {
    const merge = 'b'.repeat(40);
    const inner = shIn(r.work).sh;
    let merged = false;
    const sh = (cmd, args) => {
      if (cmd === 'gh' && args[1] === 'merge') merged = true;
      if (cmd === 'gh' && args.includes('mergeCommit')) return `${merge}\n`;
      if (merged && cmd === 'git' && args[0] === 'fetch') throw new Error('fatal: unable to access origin');
      return inner(cmd, args);
    };
    const err = await inDir(r.work, () => releaseCar({ pr: 9, sh, log: () => {}, release: COPY_RELEASE, mainStartImpl: copyStart })).catch((e) => e);
    assert.equal(err?.step, 'read the merged target');
    const hint = stopHint({ error: err, pr: 9, target: 'main' });
    assert.ok(hint.includes(`quality/prod-verify.mjs --copy-update 0.3.0 --sha ${merge} --pr 9\``), hint);
    assert.ok(!hint.includes('--version'), hint);
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});
