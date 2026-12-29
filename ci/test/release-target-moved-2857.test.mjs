// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { fakeHost } from '../../lib/code-host/fake.mjs';
import { releaseCar } from '../../train/release-queue.mjs';
import { CHANGELOG, entry, inDir, repo, shIn, WHATSNEW, wn } from '../../cloud-reviewer/test/fixtures/queue-car.mjs';

const PR = 10;
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** A train's release commit, main as it was cut from, and a second worktree of the same repository, as the dispatcher's is. */
function release(t) {
  const r = repo();
  t.after(() => fs.rmSync(r.dir, { recursive: true, force: true }));
  r.g('checkout', '-qb', 'train/0.9.98');
  r.w('VERSION', '0.1.11.0\n');
  r.w('apps/web/package.json', '{\n  "name": "app",\n  "version": "0.1.11"\n}\n');
  r.w('apps/web/src/utils/changelog.generated.json', '["0.1.11"]\n');
  r.w('CHANGELOG.md', CHANGELOG([entry('0.1.11', 'ours'), entry('0.1.10', 'ten')]));
  r.w('apps/web/src/content/release-notes.md', WHATSNEW([wn('0.1.11', 'Ours.'), wn('0.1.10', 'Ten.')]));
  r.g('add', '-A');
  r.g('commit', '-qm', 'the release');
  const beside = path.join(r.dir, 'dispatcher');
  git(r.work, 'worktree', 'add', '-q', '--detach', beside, 'origin/main');
  return { ...r, beside, head: git(r.work, 'rev-parse', 'HEAD') };
}

/** The queue on it, `duringChecks` run while the candidate waits for its checks. */
async function queue(r, duringChecks) {
  const host = fakeHost({ prs: [{ number: PR, head: r.head, state: 'OPEN', title: 'feat: ours (#10)', branch: 'train/0.9.98' }] });
  const { sh, calls } = shIn(r.work);
  const redChecks = async () => (duringChecks(), []);
  const out = await inDir(r.work, () => releaseCar({ pr: PR, target: 'main', train: 7, releaseDate: () => '2026-10-08', sh, host, tag: () => null, headWaitMs: 0, recordImpl: async () => ({ ok: true }), log: () => {}, redChecks })).catch((e) => e);
  return { out, tested: calls.some((c) => /cloud-test\.sh$/.test(c[0])), merged: host.calls.some((c) => c[0] === 'merge'), state: host.field(PR, 'state').value };
}

// protects: a release merged into a main it was never tested with, the new commit read as the tested one (integration)
test('[2857-6a8ef4] a target that moved while the candidate waited for its checks, already fetched by another worktree, stops the release: nothing is tested or merged', async (t) => {
  const r = release(t);
  const before = git(r.work, 'rev-parse', 'origin/main');
  const q = await queue(r, () => {
    fs.writeFileSync(path.join(r.beside, 'outside.js'), 'export const outside = 1;\n');
    git(r.beside, 'add', '-A');
    git(r.beside, 'commit', '-qm', 'merged outside the queue');
    git(r.beside, 'push', '-q', 'origin', 'HEAD:main');
    git(r.beside, 'fetch', '-q', 'origin', 'main');
  });
  assert.notEqual(git(r.work, 'rev-parse', 'origin/main'), before, "the other worktree's fetch is seen in this one");
  assert.deepEqual([q.out?.message, q.out?.step, q.out?.merged], ['origin/main moved during the release: run the queue again', 'start', false]);
  assert.deepEqual([q.tested, q.merged, q.state], [false, false, 'OPEN']);
});

// protects: a release held although its target stood still during the wait (integration)
test('a target that stood still while the candidate waited is tested and merged', async (t) => {
  const r = release(t);
  const q = await queue(r, () => git(r.beside, 'fetch', '-q', 'origin', 'main'));
  assert.equal(q.out instanceof Error ? q.out.message : null, null);
  assert.deepEqual([q.tested, q.merged, q.state], [true, true, 'MERGED']);
});
