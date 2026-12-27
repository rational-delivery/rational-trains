// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { announcement, conflictBlocks, hasConflictMarkers, heldBy, holder, interruptedState, releaseCar, resolveToTarget, running, stopHint, PR_HEAD_FIELDS } from '../../train/release-queue.mjs';
import { releaseVersion } from '../../train/versions.mjs';
import { carsMerged, mergesOf, trainRelease, unmergedPrs } from '../../train/train-release.mjs';
import { issueOfTitle } from '../../lib/car-issue.mjs';
import { namedIssue } from '../../quality/sync.mjs';
import { buildFailed, waitLive } from '../../quality/prod-verify.mjs';
import { verifyPreview } from '../../train/preview-verify.mjs';
import { productRoot, systemPrefix } from '../../lib/system-root.mjs';
import { oneSide, productTextCheck } from '../../ci/test/fixtures/product.mjs';

const textCheck = await productTextCheck();

const QUEUE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../train/release-queue.mjs');
const VERSIONS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../train/versions.mjs');
const CHANGELOG = (entries) => `# Changelog\n\n<!-- new entries go directly below this line -->\n${entries.map((e) => `\n${e}`).join('')}`;
const WHATSNEW = (entries) => `<!--\n  rules\n-->\n${entries.map((e) => `\n${e}`).join('')}`;
const entry = (v, text) => `## ${v} — 2026-10-08\n\n- ${text}\n`;
const wn = (v, text) => `## ${v}\n\n${text}\n`;

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-875-'));
  execFileSync('git', ['init', '-q', '--bare', 'origin.git'], { cwd: dir });
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  const g = (...a) => execFileSync('git', a, { cwd: work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const w = (f, t) => {
    fs.mkdirSync(path.dirname(path.join(work, f)), { recursive: true });
    fs.writeFileSync(path.join(work, f), t);
  };
  const read = (f) => fs.readFileSync(path.join(work, f), 'utf8');
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 't@t');
  g('config', 'user.name', 't');
  g('config', 'merge.conflictStyle', 'merge');
  w('VERSION', '0.1.10.0\n');
  w('apps/web/package.json', '{\n  "name": "app",\n  "version": "0.1.10"\n}\n');
  w('apps/web/src/utils/changelog.generated.json', '["0.1.10"]\n');
  w('CHANGELOG.md', CHANGELOG([entry('0.1.10', 'ten')]));
  w('apps/web/src/content/release-notes.md', WHATSNEW([wn('0.1.10', 'Ten.')]));
  w('apps/web/scripts/generate-changelog.mjs', "import fs from 'node:fs';\nconst v = fs.readFileSync('VERSION', 'utf8').trim().split('.').slice(0, 3).join('.');\nfs.writeFileSync('apps/web/src/utils/changelog.generated.json', JSON.stringify([v]) + '\\n');\n");
  w('src/shared.js', 'export const a = 1;\n');
  g('add', '-A');
  g('commit', '-qm', 'base');
  g('remote', 'add', 'origin', path.join(dir, 'origin.git'));
  g('push', '-q', 'origin', 'main');
  return { dir, work, g, w, read, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

function race({ notes = true } = {}) {
  const r = repo();
  r.g('checkout', '-qb', 'car');
  r.w('src/car.js', 'export const car = 1;\n');
  r.w('VERSION', '0.1.11.0\n');
  r.w('apps/web/package.json', '{\n  "name": "app",\n  "version": "0.1.11"\n}\n');
  if (notes) {
    r.w('CHANGELOG.md', CHANGELOG([entry('0.1.11', 'ours'), entry('0.1.10', 'ten')]));
    r.w('apps/web/src/content/release-notes.md', WHATSNEW([wn('0.1.11', 'Ours.'), wn('0.1.10', 'Ten.')]));
  }
  r.g('add', '-A');
  r.g('commit', '-qm', 'car');
  r.g('checkout', '-q', 'main');
  r.w('src/other.js', 'export const other = 1;\n');
  r.w('VERSION', '0.1.11.0\n');
  r.w('apps/web/package.json', '{\n  "name": "app",\n  "version": "0.1.11"\n}\n');
  r.w('CHANGELOG.md', CHANGELOG([entry('0.1.11', 'theirs'), entry('0.1.10', 'ten')]));
  r.w('apps/web/src/content/release-notes.md', WHATSNEW([wn('0.1.11', 'Theirs.'), wn('0.1.10', 'Ten.')]));
  r.g('add', '-A');
  r.g('commit', '-qm', 'other car');
  r.g('push', '-q', 'origin', 'main');
  r.g('checkout', '-q', 'car');
  return r;
}

// gh, the cloud tests and the verify steps are stand-ins; git and node run for real, in the work tree.
function shIn(work, { mergeCommit = null } = {}) {
  const calls = [];
  let pushed = null;
  const sh = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === `${systemPrefix()}ci/cloud-test.sh`) return '';
    if (cmd === 'gh') {
      if (args.includes(PR_HEAD_FIELDS)) return JSON.stringify({ headRefName: 'car', headRefOid: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: work, encoding: 'utf8' }).trim(), title: 'v0.1.11.0 feat: ours (#9)' });
      if (args[1] === 'view' && args.includes('title')) return 'v0.1.11.0 feat: ours (#9)\n';
      if (args[1] === 'view' && args.includes('state')) return 'MERGED\n';
      if (args[1] === 'view' && args.includes('headRefName')) return 'car\n';
      if (args[1] === 'view' && args.includes('headRefOid')) return `${pushed}\n`;
      if (args[1] === 'view' && args.includes('mergeCommit')) return `${mergeCommit ?? ''}\n`;
      if (args[0] === 'api' && /\/sub_issues/.test(args[1])) return '[]\n';
      return '';
    }
    if (cmd === 'node' && /verify\.mjs$/.test(args[0])) return '';
    if (cmd === 'git' && args[0] === 'push') {
      pushed = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: work, encoding: 'utf8' }).trim();
      return '';
    }
    return execFileSync(cmd, args, { cwd: work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  };
  return { sh, calls };
}

const inDir = async (dir, fn) => {
  const before = process.cwd();
  process.chdir(dir);
  try {
    return await fn();
  } finally {
    process.chdir(before);
  }
};

test('a worktree an interrupted run left is named as that, and left alone', async () => {
  const r = race();
  try {
    r.g('fetch', '-q', 'origin', 'main');
    assert.throws(() => r.g('merge', '--no-edit', 'origin/main'));
    const { sh, calls } = shIn(r.work);
    await assert.rejects(inDir(r.work, () => releaseCar({ pr: 9, releaseDate: () => '2026-10-08', sh, log: () => {} })), /^Error: a merge is in progress in this worktree, as an interrupted run leaves one: look at it \(`git status`\); if nobody is resolving it by hand, `git merge --abort`, then run the queue again$/);
    assert.equal(calls.some((c) => c[0] === 'gh' || c[0] === `${systemPrefix()}ci/cloud-test.sh`), false);
    assert.ok(r.g('rev-parse', '-q', '--verify', 'MERGE_HEAD').trim(), 'the merge is left for whoever holds it');
    r.g('merge', '--abort');
    // A git that was killed leaves its index lock.
    const lock = path.join(r.work, '.git', 'index.lock');
    fs.writeFileSync(lock, '');
    await assert.rejects(inDir(r.work, () => releaseCar({ pr: 9, releaseDate: () => '2026-10-08', sh, log: () => {} })), /git's index lock is there \(\.git\/index\.lock\), as a git that was killed leaves it: when no git runs in this worktree, remove it, then run the queue again/);
    assert.ok(fs.existsSync(lock), 'never removed by the queue');
    fs.rmSync(lock);
    assert.equal(await inDir(r.work, () => interruptedState({ sh })), null);
    const paused = [];
    let looks = 0;
    assert.equal(await inDir(r.work, () => interruptedState({ sh, exists: () => ++looks < 2, pause: (ms) => paused.push(ms) })), null);
    assert.deepEqual(paused, [1000]);
    paused.length = 0;
    assert.match(await inDir(r.work, () => interruptedState({ sh, exists: () => true, pause: (ms) => paused.push(ms) })), /^git's index lock is there/);
    assert.deepEqual(paused, [1000, 2000]);
    const out = await inDir(r.work, () => releaseCar({ pr: 9, releaseDate: () => '2026-10-08', sh, log: () => {} }));
    assert.equal(out.version, '0.1.12.0');
  } finally {
    r.done();
  }
});

test('a dry run leaves the branch where it found it, a dry run that stopped too', { skip: oneSide() }, async () => {
  const r = race();
  try {
    const head = r.g('rev-parse', 'HEAD').trim();
    const { sh, calls } = shIn(r.work);
    const said = [];
    const out = await inDir(r.work, () => releaseCar({ pr: 9, dryRun: true, releaseDate: () => '2026-10-08', sh, log: (l) => said.push(l) }));
    assert.deepEqual([out.dryRun, out.version], [true, '0.1.12.0'], 'the look still shows the version it would take');
    assert.equal(r.g('rev-parse', 'HEAD').trim(), head);
    assert.equal(r.g('status', '--porcelain'), '');
    assert.equal(r.read('VERSION'), '0.1.11.0\n');
    assert.equal(calls.some((c) => c[0] === `${systemPrefix()}ci/cloud-test.sh` || (c[0] === 'git' && c[1] === 'push') || (c[0] === 'gh' && c[2] === 'merge')), false);
    assert.equal(said.at(-1), `== dry run: the branch is back at ${head.slice(0, 8)}, nothing of the run left in it`);
  } finally {
    r.done();
  }
  const s = race({ notes: false });
  try {
    const head = s.g('rev-parse', 'HEAD').trim();
    const { sh } = shIn(s.work);
    await assert.rejects(inDir(s.work, () => releaseCar({ pr: 9, dryRun: true, releaseDate: () => '2026-10-08', sh, log: () => {} })), /take the next free version: the car has no CHANGELOG\.md section for 0\.1\.11/);
    assert.equal(s.g('rev-parse', 'HEAD').trim(), head, 'the merge commit is gone again');
    assert.equal(s.g('status', '--porcelain'), '');
  } finally {
    s.done();
  }
  const u = race();
  try {
    u.w('apps/web/scripts/generate-changelog.mjs', "import fs from 'node:fs';\nfs.writeFileSync('stray.txt', 'x\\n');\n");
    u.g('commit', '-qam', 'a generator that writes beside the release files');
    const head = u.g('rev-parse', 'HEAD').trim();
    const { sh } = shIn(u.work);
    const said = [];
    await assert.rejects(inDir(u.work, () => releaseCar({ pr: 9, dryRun: true, releaseDate: () => '2026-10-08', sh, log: (l) => said.push(l) })), /regenerate the generated files: files other than the release files changed: stray\.txt/);
    assert.equal(u.g('rev-parse', 'HEAD').trim(), head);
    assert.equal(said.at(-1), `!! dry run: the branch is back at ${head.slice(0, 8)}, but 1 file(s) the run left are still here: stray.txt`);
    assert.ok(fs.existsSync(path.join(u.work, 'stray.txt')), 'named, not removed');
  } finally {
    u.done();
  }
  const t = repo();
  try {
    t.g('checkout', '-qb', 'train/0.5.x');
    t.w('src/other.js', 'export const other = 1;\n');
    t.g('add', '-A');
    t.g('commit', '-qm', 'another car');
    t.g('push', '-q', 'origin', 'train/0.5.x');
    t.g('checkout', '-qb', 'feat/9-x', 'HEAD~1');
    t.w('src/car.js', 'export const car = 1;\n');
    t.w('changelog.d/9.md', '- **A car** (#9).\n');
    t.g('add', '-A');
    t.g('commit', '-qm', 'car');
    const head = t.g('rev-parse', 'HEAD').trim();
    const { sh } = shIn(t.work);
    const out = await inDir(t.work, () => releaseCar({ pr: 9, dryRun: true, target: 'train/0.5.x', train: 7, sh, log: () => {} }));
    assert.equal(out.dryRun, true);
    assert.deepEqual([t.g('rev-parse', 'HEAD').trim(), t.g('status', '--porcelain')], [head, '']);
  } finally {
    t.done();
  }
});

test("the lock's note: a holder that is gone is said to be gone", async () => {
  const ended = spawnSync('true');
  const dead = ended.pid;
  assert.equal(running(dead), false);
  assert.equal(running(process.pid), true);
  assert.equal(running(undefined), null);
  assert.equal(running(1, () => { throw Object.assign(new Error('x'), { code: 'EPERM' }); }), true, "another user's process runs");
  assert.equal(heldBy(null), '');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-home-875-'));
  try {
    const lock = path.join(home, '.rational-trains', 'release.lock');
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    fs.writeFileSync(`${lock}.json`, JSON.stringify({ pr: 41, cwd: '/x/acme-wt-41', since: '2026-10-08T21:00:00Z', pid: dead }));
    assert.deepEqual(holder(lock), { pr: 41, cwd: '/x/acme-wt-41', since: '2026-10-08T21:00:00Z', pid: dead, gone: true });
    const holderProc = spawn('flock', [lock, 'sh', '-c', 'echo held; exec sleep 30'], { detached: true });
    await once(holderProc.stdout, 'data', { signal: AbortSignal.timeout(60_000) });
    const waited = spawnSync(process.execPath, [QUEUE, '--pr', '42', '--wait', '1', '--dry-run'], { env: { ...process.env, HOME: home }, encoding: 'utf8', cwd: home });
    assert.match(waited.stdout, new RegExp(`== the release lock is held; its note names PR #41 \\(pid ${dead}, since 2026-10-08T21:00:00Z\\), a run that has ended, so the note is stale and the holder unnamed; waiting up to 1 s`));
    fs.writeFileSync(`${lock}.json`, JSON.stringify({ pr: 43, cwd: '/x/acme-wt-43', since: '2026-10-08T22:00:00Z', pid: holderProc.pid }));
    const named = spawnSync(process.execPath, [QUEUE, '--pr', '42', '--wait', '1', '--dry-run'], { env: { ...process.env, HOME: home }, encoding: 'utf8', cwd: home });
    assert.match(named.stdout, /== the release lock is held by PR #43 \(\/x\/acme-wt-43\) since 2026-10-08T22:00:00Z; waiting up to 1 s/);
    // flock's child holds the lock too: the whole group goes (#1225).
    process.kill(-holderProc.pid);
    await new Promise((resolve) => holderProc.on('exit', resolve));
    fs.writeFileSync(`${lock}.json`, JSON.stringify({ pr: 41, cwd: '/x/acme-wt-41', since: '2026-10-08T21:00:00Z', pid: dead }));
    const next = spawnSync(process.execPath, [QUEUE, '--pr', '42', '--dry-run'], { env: { ...process.env, HOME: home }, encoding: 'utf8', cwd: home });
    assert.match(next.stdout, new RegExp(`== a stale lock note from PR #41 \\(pid ${dead}, since 2026-10-08T21:00:00Z\\) is replaced: that run ended without removing it`));
    assert.equal(fs.existsSync(`${lock}.json`), false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

/** git's own conflict for three versions of a file, as `git merge-file` writes it (it exits with the count). */
function gitConflict({ base, ours, theirs, style = 'merge' }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crlf-875-'));
  try {
    for (const [f, t] of Object.entries({ base, ours, theirs })) fs.writeFileSync(path.join(dir, f), t);
    const args = ['merge-file', '-p', ...(style === 'diff3' ? ['--diff3'] : []), '-L', 'HEAD', '-L', 'base', '-L', 'origin/main', 'ours', 'base', 'theirs'];
    try {
      return execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      return error.stdout;
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("a CRLF file: git's CRLF markers are markers, and the endings are kept", () => {
  for (const style of ['merge', 'diff3']) {
    const text = gitConflict({ base: 'a\r\n"version": "0.1.10"\r\nz\r\n', ours: 'a\r\n"version": "0.1.11"\r\nz\r\n', theirs: 'a\r\n"version": "0.1.12"\r\nz\r\n', style });
    assert.match(text, /^=======\r$/m, `${style}: git wrote the separator with CRLF`);
    assert.equal(hasConflictMarkers(text), true);
    assert.equal(resolveToTarget(text), 'a\r\n"version": "0.1.12"\r\nz\r\n', style);
    assert.deepEqual(conflictBlocks(text).blocks, [{ ours: ['"version": "0.1.11"\r'], base: style === 'diff3' ? ['"version": "0.1.10"\r'] : null, theirs: ['"version": "0.1.12"\r'] }], style);
  }
  assert.throws(() => resolveToTarget('<<<<<<< HEAD\r\nx\r\n=======\r\ny\r\n=======\r\n>>>>>>> origin/main\r\n'), /an ambiguous conflict block: a "=======" line inside it/);
});

test('a stop after the merge prints a command that runs as printed, the merge commit in it', { skip: oneSide() }, async () => {
  const sha = 'c'.repeat(40);
  assert.equal(stopHint({ error: { merged: true, version: '0.1.12.0' }, pr: 9, target: 'main' }), `The PR **is merged** as v0.1.12.0; only this step failed. Finish it by hand (\`node ${systemPrefix()}quality/prod-verify.mjs --version 0.1.12 --pr 9\`); do not run the queue again.`);
  assert.equal(stopHint({ error: { merged: true, sha }, pr: 9, target: 'train/0.5.x' }), `The PR **is merged**; only this step failed. Finish it by hand (\`node rational-trains/train/preview-verify.mjs --branch train/0.5.x --sha ${sha} --pr 9\`); do not run the queue again.`);
  assert.match(stopHint({ error: { merged: true, sha: null }, pr: 9, target: 'train/0.5.x' }), /--sha "\$\(gh pr view 9 --json mergeCommit --jq \.mergeCommit\.oid\)" --pr 9`/);
  for (const target of ['main', 'train/0.5.x']) assert.doesNotMatch(stopHint({ error: { merged: true }, pr: 9, target }), /<the merge commit/);
  assert.match(stopHint({ error: { merged: 'issued' }, pr: 9, target: 'main' }), /^\*\*The merge was issued\*\* but not confirmed/);
  assert.equal(stopHint({ error: new Error('x'), pr: 9, target: 'main' }), 'The car stays at Ready for Deployment; nothing was merged.');
  const t = repo();
  try {
    t.g('checkout', '-qb', 'train/0.5.x');
    t.g('push', '-q', 'origin', 'train/0.5.x');
    t.g('checkout', '-qb', 'feat/9-x');
    t.w('src/car.js', 'export const car = 1;\n');
    t.w('changelog.d/9.md', '- **A car** (#9).\n');
    t.g('add', '-A');
    t.g('commit', '-qm', 'car');
    const { sh: base } = shIn(t.work, { mergeCommit: sha });
    let mergedYet = false;
    const sh = (cmd, args, opts) => {
      if (cmd === 'gh' && args[1] === 'merge') mergedYet = true;
      if (mergedYet && cmd === 'git' && args[0] === 'fetch') throw new Error('fatal: unable to access the remote');
      return base(cmd, args, opts);
    };
    const err = await inDir(t.work, () => releaseCar({ pr: 9, target: 'train/0.5.x', train: 7, sh, log: () => {} })).catch((e) => e);
    assert.match(err.message, /^read the merged target: fatal: unable to access the remote/);
    assert.deepEqual([err.merged, err.sha], [true, sha]);
    assert.match(stopHint({ error: err, pr: 9, target: 'train/0.5.x' }), new RegExp(`--sha ${sha} --pr 9`));
  } finally {
    t.done();
  }
});

test('a train car past the next version takes the next, never a gap', () => {
  assert.equal(releaseVersion('0.5.22.0', '0.5.20.0'), '0.5.21.0');
  assert.equal(releaseVersion('0.5.22.0', '0.5.20.4'), '0.5.21.0');
  assert.equal(releaseVersion('0.5.21.0', '0.5.20.4'), '0.5.21.0', 'the next one is kept');
  assert.equal(releaseVersion('0.5.20.0', '0.5.20.0'), '0.5.21.0', 'a taken one moves on');
  assert.equal(releaseVersion('0.5.20.3', '0.5.20.1'), '0.5.20.2', 'a manual release past the next takes the next');
  assert.equal(releaseVersion('0.6.0.0', '0.5.20.0'), '0.6.0.0', 'a new phase is kept');
  assert.equal(releaseVersion('0.6.3.0', '0.5.20.0'), '0.6.0.0');
  assert.equal(releaseVersion('0.5.7.0', '0.1.248.0'), '0.5.0.0');
  assert.equal(releaseVersion('0.5.0.0', '0.1.248.0'), '0.5.0.0');
});

test('versions.mjs next fetches main first, and says so when it cannot', () => {
  const r = repo();
  try {
    r.w('VERSION', '0.5.2.0\n');
    r.g('commit', '-qam', '0.5.2.0');
    r.g('push', '-q', 'origin', 'main');
    const other = path.join(r.dir, 'other');
    execFileSync('git', ['clone', '-q', '-b', 'main', path.join(r.dir, 'origin.git'), other]);
    fs.writeFileSync(path.join(other, 'VERSION'), '0.5.3.0\n');
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qam', '0.5.3.0'], { cwd: other });
    execFileSync('git', ['push', '-q', 'origin', 'main'], { cwd: other });
    assert.equal(r.g('show', 'origin/main:VERSION'), '0.5.2.0\n', 'the local ref is behind');
    const fresh = spawnSync(process.execPath, [VERSIONS, 'next', '--manual'], { cwd: r.work, encoding: 'utf8' });
    assert.deepEqual([fresh.status, fresh.stdout, fresh.stderr], [0, '0.5.3.1\n', '']);
    r.g('remote', 'set-url', 'origin', path.join(r.dir, 'gone.git'));
    const offline = spawnSync(process.execPath, [VERSIONS, 'next', '--train'], { cwd: r.work, encoding: 'utf8' });
    assert.equal(offline.stdout, '0.5.4.0\n');
    assert.match(offline.stderr, /^!! versions: origin\/main could not be fetched \(.+\); this reads the local origin\/main, which may be behind\n$/);
  } finally {
    r.done();
  }
});

test("the queue reads a PR title's car as the journal does", () => {
  for (const title of ['A car (#613)', 'A car (#613) ', 'v0.5.1.0 train: Watchlist (#504)', 'x (#613) (see #59)', 'x (#613) and more', 'Fix (#12) then (#13)', 'no car', '(#7)', 'x (#0)', '']) {
    assert.equal(issueOfTitle(title), namedIssue({ title }), JSON.stringify(title));
  }
  assert.equal(issueOfTitle('Fix (#12) then (#13)'), 13);
  assert.equal(issueOfTitle('x (#613) (see #59)'), null);
});

test('the merges into a branch: separators only, branches at any depth, an unnamed one kept', () => {
  const sha = (c) => c.repeat(40);
  const log = [
    `${sha('a')}\x1fMerge pull request #701 from example-owner/claude/feat/613-statuses\x1fStatuses (#613)\n`,
    `${sha('b')}\x1fMerge pull request #702 from example-owner/Feat/606-flags\x1fFlags\n\nFrom the run:\nMerge pull request #9 from example-owner/feat/99-not-a-car\nMerge pull request #8 from x/fix/98-nor-this\n`,
    `${sha('c')}\x1fMerge pull request #703 from example-owner/hotfix-ui\x1fa hotfix\n`,
    `${sha('d')}\x1fMerge remote-tracking branch 'origin/main' into train/0.5.1\x1f\n`,
  ].join('\x1e');
  assert.deepEqual(mergesOf(log), [
    { sha: sha('a'), pr: 701, branch: 'claude/feat/613-statuses', title: 'Statuses (#613)', issue: 613 },
    { sha: sha('b'), pr: 702, branch: 'Feat/606-flags', title: 'Flags', issue: 606 },
    { sha: sha('c'), pr: 703, branch: 'hotfix-ui', title: 'a hotfix', issue: null },
  ]);
  assert.deepEqual(carsMerged(log), [613, 606], 'no car from the quoted log');
  assert.deepEqual(carsMerged('Merge pull request #701 from example-owner/feat/613-a\nMerge pull request #702 from example-owner/fix/606-b'), [613, 606]);
  assert.deepEqual(unmergedPrs({ '613.md': '- **Statuses** (#613): x (PR #701).\n- more (#613, PR #799).\n', '606.md': '- Flags (#606), as PR #12 did (PR #702).\n' }, mergesOf(log)), [{ file: '613.md', pr: 799 }]);
});

function trainWithMerges() {
  const r = repo();
  r.w('VERSION', '0.5.0.2\n');
  r.w('apps/web/package.json', '{\n  "name": "app",\n  "version": "0.5.0"\n}\n');
  r.w('changelog.d/README.md', 'fragments\n');
  r.g('add', '-A');
  r.g('commit', '-qm', '0.5.0.2');
  r.g('push', '-q', 'origin', 'main');
  r.g('checkout', '-qb', 'train/0.5.1');
  const car = (branch, files, message) => {
    r.g('checkout', '-qb', branch, 'train/0.5.1');
    for (const [f, t] of Object.entries(files)) r.w(f, t);
    r.g('add', '-A');
    r.g('commit', '-qm', branch);
    r.g('checkout', '-q', 'train/0.5.1');
    r.g('merge', '-q', '--no-ff', branch, '-m', message);
  };
  car('claude/feat/613-statuses', { 'changelog.d/613.md': '- **Statuses** (#613) (PR #701).\n' }, 'Merge pull request #701 from example-owner/claude/feat/613-statuses\n\nStatuses (#613)');
  car('fix/606-flags', { 'changelog.d/606.md': '- **Flags** (#606) (PR #799).\n' }, 'Merge pull request #702 from example-owner/fix/606-flags\n\nFlags (#606)\n\nThe run, quoted:\nMerge pull request #5 from example-owner/feat/55-not-a-car');
  car('hotfix-ui', { 'src/ui.js': 'export const ui = 1;\n' }, 'Merge pull request #703 from example-owner/hotfix-ui\n\nA hotfix');
  car('chore-notes', { 'changelog.d/620.md': '- **Notes** (#620) (PR #704).\n' }, 'Merge pull request #704 from example-owner/chore-notes\n\nNotes');
  r.g('push', '-q', 'origin', 'train/0.5.1');
  return r;
}

test("the train's release names a merge it cannot place, and a guessed PR number", { skip: oneSide() }, () => {
  const r = trainWithMerges();
  try {
    const said = [];
    const sh = (cmd, args) => (cmd === 'gh' ? 'https://github.com/o/r/pull/710\n' : execFileSync(cmd, args, { cwd: r.work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
    const plan = '| # | car |\n|---|---|\n| 1 | #613: statuses |\n| 2 | #606: flags |\n';
    const readTrainImpl = () => ({ title: 'x', body: `**Short name:** Statuses\n**Version:** 0.5.1\n\n${plan}\n## What's new\n\nA thing.\n`, cars: [613, 606] });
    const base = { train: 640, sh, readTrainImpl, lowerImpl: () => ({ run: 'stand-in', lowered: [], files: [], didNotRun: [], above: [], invalid: [] }), today: () => '2026-10-20', readFile: (f) => fs.readFileSync(path.join(r.work, f), 'utf8'), writeFile: (f, t) => fs.writeFileSync(path.join(r.work, f), t), listDir: (d) => fs.readdirSync(path.join(r.work, d)), log: (l) => said.push(l), textCheck };
    const out = trainRelease({ ...base, dryRun: true });
    assert.deepEqual(out.files, ['613.md', '606.md', '620.md'], 'no fragment asked of #55, the quoted log');
    assert.deepEqual(said.filter((l) => l.startsWith('!!')), [
      '!! PR #703 (from hotfix-ui) is merged into train/0.5.1, names no car (no issue in its branch, no "(#N)" ending its title) and brought no fragment: if it is a car\'s work, its note must be in changelog.d/ before the release',
      '!! changelog.d/606.md names PR #799, which is not merged into train/0.5.1: a number guessed before the PR existed? correct the fragment before the release',
    ]);
    r.g('rm', '-q', 'changelog.d/613.md');
    r.g('commit', '-qm', 'lose a note');
    r.g('push', '-q', 'origin', 'train/0.5.1');
    assert.throws(() => trainRelease({ ...base, dryRun: true }), /no fragment for #613, merged into train\/0\.5\.1: add changelog\.d\/613\.md first/);
  } finally {
    r.done();
  }
});

function fragmentReads(text, exists) {
  const READ = /\b(?:existsSync|readFileSync|readFile|statSync|lstatSync|accessSync|access|stat|lstat|createReadStream|read)\s*\(/;
  const out = [];
  String(text).split('\n').forEach((line, i) => {
    if (!READ.test(line)) return;
    for (const m of line.matchAll(/changelog\.d\/(\d+)\.md/g)) if (exists(`changelog.d/${m[1]}.md`)) out.push({ line: i + 1, fragment: `changelog.d/${m[1]}.md` });
  });
  return out;
}

test('no test reads a real changelog.d fragment, which the release removes', () => {
  const root = productRoot();
  const real = (f) => f === 'changelog.d/0.md';
  assert.deepEqual(fragmentReads("  assert.ok(fs.existsSync(path.join(root, 'changelog.d/0.md')));\n", real), [{ line: 1, fragment: 'changelog.d/0.md' }]);
  assert.deepEqual(fragmentReads("    { path: 'changelog.d/0.md', additions: 4 },\n  w('changelog.d/0.md', '- x');\n", real), []);
  const exists = (f) => fs.existsSync(path.join(root, f));
  const found = [];
  const walk = function* (dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) yield* walk(full);
      else if (/\.test\.(?:m?js|jsx|ts|tsx)$/.test(e.name)) yield full;
    }
  };
  for (const top of ['apps', 'rational-trains', 'services', 'packages', 'tools']) {
    if (!fs.existsSync(path.join(root, top))) continue;
    for (const file of walk(path.join(root, top))) for (const hit of fragmentReads(fs.readFileSync(file, 'utf8'), exists)) found.push(`${path.relative(root, file)}:${hit.line} reads ${hit.fragment}`);
  }
  assert.deepEqual(found, [], 'the release removes these fragments: assert on something that stays (the CHANGELOG entry is the release\'s, not the car\'s)');
});

const deployment = ({ id, project = 'acme-app', started, ended = null, conclusion = null }) => {
  const base = { app: { slug: 'cloudflare-workers-and-pages' }, name: `Cloudflare Pages: ${project}`, details_url: `https://dash.cloudflare.com/x/pages/view/${project}/${id}` };
  return [{ ...base, status: 'in_progress', conclusion: null, started_at: started }, ...(ended ? [{ ...base, status: 'completed', conclusion, started_at: ended, completed_at: ended }] : [])];
};

test('a failed Cloudflare build is said at once, a retry still waited for', async () => {
  const failed = deployment({ id: 'cbacd724', started: '2026-10-10T10:12:25Z', ended: '2026-10-10T10:15:04Z', conclusion: 'failure' });
  const marketing = deployment({ id: 'm1', project: 'acme-software-github-io', started: '2026-10-10T10:12:00Z', ended: '2026-10-10T10:13:12Z', conclusion: 'success' });
  const retry = deployment({ id: '5a828620', started: '2026-10-10T10:43:50Z' });
  const retried = deployment({ id: '5a828620', started: '2026-10-10T10:43:50Z', ended: '2026-10-10T10:45:07Z', conclusion: 'success' });
  assert.deepEqual(buildFailed([...failed, ...marketing]), { link: 'https://dash.cloudflare.com/x/pages/view/acme-app/cbacd724', conclusion: 'failure' });
  assert.equal(buildFailed([...failed, ...retry]), null, 'a retry is building');
  assert.equal(buildFailed([...failed, ...retried]), null, 'a retry succeeded');
  assert.equal(buildFailed(deployment({ id: 'a', started: '2026-10-10T10:12:25Z' })), null, 'still building');
  assert.equal(buildFailed([]), null);
  assert.equal(buildFailed(deployment({ id: 'm2', project: 'acme-software-github-io', started: '2026-10-10T10:12:00Z', ended: '2026-10-10T10:13:12Z', conclusion: 'failure' })), null, "another project's failure");
  assert.equal(buildFailed(deployment({ id: 'c', started: '2026-10-10T10:12:25Z', ended: '2026-10-10T10:13:00Z', conclusion: 'cancelled' }))?.conclusion, 'cancelled');
  let t = 0;
  let sleeps = 0;
  const looks = [[...deployment({ id: 'cbacd724', started: '2026-10-10T10:12:25Z' })], failed];
  const prod = await waitLive({ version: '0.5.5.0', sha: 'f'.repeat(40), timeoutMs: 1_800_000, servesImpl: async () => ({ live: false, bundle: 'assets/index-old.js' }), buildImpl: () => buildFailed(looks.shift() ?? failed), sleep: async (ms) => { t += ms; sleeps += 1; }, now: () => t });
  assert.deepEqual([prod.live, prod.build?.conclusion, sleeps], [false, 'failure', 1]);
  assert.deepEqual((await waitLive({ version: '0.5.5.0', sha: 'f'.repeat(40), timeoutMs: 1, servesImpl: async () => ({ live: true, bundle: 'b' }), buildImpl: () => assert.fail('not read once live') })).live, true);
  t = 0;
  assert.deepEqual(Object.keys(await waitLive({ version: '0.5.5.0', timeoutMs: 40_000, servesImpl: async () => ({ live: false }), buildImpl: () => assert.fail('no commit, no read'), sleep: async (ms) => { t += ms; }, now: () => t })), ['live', 'seen']);
  t = 0;
  const preview = await verifyPreview({ branch: 'train/0.5.5', sha: 'e'.repeat(40), timeoutMs: 1_200_000, listImpl: () => [], buildImpl: () => buildFailed(failed), sleep: async (ms) => { t += ms; }, now: () => t });
  assert.deepEqual([preview.ok, preview.final, preview.why, t], [false, true, "Cloudflare's build of eeeeeeee ended failure (https://dash.cloudflare.com/x/pages/view/acme-app/cbacd724)", 0]);
});

test("the announcement says where main is, and this PR's merge commit apart when they differ", async () => {
  assert.equal(announcement({ pr: 9, version: '0.5.6.0', targetBranch: 'main', targetSha: 'abc', tipSha: 'abc', files: [] }).split('\n')[0], 'Release announcement: PR #9 merged into main as v0.5.6.0; main is now abc. Next free version: 0.5.6.1 (a manual release), 0.5.7.0 (the next train).');
  assert.equal(announcement({ pr: 9, version: '0.5.6.0', targetBranch: 'main', targetSha: 'abc', tipSha: 'def', files: [] }).split('\n')[0], 'Release announcement: PR #9 merged into main as v0.5.6.0; its merge commit is abc, and main is now def, another merge after it. Next free version: 0.5.6.1 (a manual release), 0.5.7.0 (the next train).');
  const r = race();
  try {
    const own = 'a'.repeat(40);
    const { sh } = shIn(r.work, { mergeCommit: own });
    const out = await inDir(r.work, () => releaseCar({ pr: 9, releaseDate: () => '2026-10-08', sh, log: () => {} }));
    const tip = r.g('rev-parse', 'origin/main').trim();
    assert.equal(out.targetSha, own);
    assert.match(out.announcement, new RegExp(`; its merge commit is ${own}, and main is now ${tip}, another merge after it\\.`));
  } finally {
    r.done();
  }
});
