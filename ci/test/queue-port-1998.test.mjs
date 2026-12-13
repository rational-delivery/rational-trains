import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { fakeHost } from '../../lib/code-host/fake.mjs';
import { attempt } from '../../lib/code-host/port.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { authorityHold } from '../../train/queue-authority.mjs';
import { releaseCar, touchesCheck } from '../../train/release-queue.mjs';
import { CHANGELOG, entry, inDir, repo, shIn, trainCar, wn, WHATSNEW } from '../../cloud-reviewer/test/fixtures/queue-car.mjs';
import { oneSide } from './fixtures/product.mjs';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const GH_PR_CALL = /\[\s*['"`]pr['"`]\s*,\s*['"`](?:checkout|checks|close|comment|create|diff|edit|list|lock|merge|ready|reopen|review|revert|status|unlock|update-branch|view)['"`]|\/pulls\//;
const COMMENT = /^\s*(?:\/\/|\/\*|\*)/;

const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

/** @param {string} text @returns {string[]} */
const prCalls = (text) => text.split('\n').filter((l) => !COMMENT.test(l) && GH_PR_CALL.test(l)).map((l) => l.trim());

test('[1998-e704ad] train/release-queue.mjs makes no gh pr call of its own: none of its code lines asks gh for a pull request', () => {
  const text = fs.readFileSync(path.join(systemRoot(), 'train/release-queue.mjs'), 'utf8');
  assert.deepEqual(prCalls(text), []);
  assert.match(text, /import \{ githubHost \} from '\.\.\/lib\/code-host\/github\/pr\.mjs';/);
  const before = [
    "sh('gh', ['pr', 'merge', String(pr), '--merge', '--match-head-commit', head]);",
    "state = sh('gh', ['pr', 'view', String(pr), '--json', 'state', '--jq', '.state']).trim();",
    "open ??= JSON.parse(gh(['pr', 'list', '--state', 'open', '--limit', '200', '--json', 'number,title,headRefName']));",
    "m.files = gh(['api', '--paginate', `repos/{owner}/{repo}/pulls/${p.number}/files?per_page=100`]).split('\\n');",
  ];
  assert.deepEqual(prCalls(before.map((l) => `    ${l}`).join('\n')), before);
  const runnerRules = ["  if (['pr', 'issue'].includes(a)) return ['view', 'list'].includes(b);", "  // sh('gh', ['pr', 'view', String(pr)]) was the read", "   * `sh('gh', ['pr', 'merge'])` at the head"];
  assert.deepEqual(prCalls(runnerRules.join('\n')), []);
});

function car() {
  const c = trainCar();
  made.push(c.dir);
  if (oneSide()) {
    c.w('changelog.d/9.md', '**Change:** feature\n\n- **A car.** It does a thing (#9).\n');
    c.g('add', '-A');
    c.g('commit', '-qm', "the car's kind");
  }
  return { ...c, head: c.g('rev-parse', 'HEAD').trim() };
}

/** Its version and notes are already the ones it takes: the queue commits nothing, so the PR's head stays the tested one. */
function release() {
  const r = repo();
  made.push(r.dir);
  r.g('checkout', '-qb', 'train/0.9.98');
  r.w('src/car.js', 'export const car = 1;\n');
  r.w('VERSION', '0.1.11.0\n');
  r.w('apps/web/package.json', '{\n  "name": "app",\n  "version": "0.1.11"\n}\n');
  r.w('apps/web/src/utils/changelog.generated.json', '["0.1.11"]\n');
  r.w('CHANGELOG.md', CHANGELOG([entry('0.1.11', 'ours'), entry('0.1.10', 'ten')]));
  r.w('apps/web/src/content/release-notes.md', WHATSNEW([wn('0.1.11', 'Ours.'), wn('0.1.10', 'Ten.')]));
  r.g('add', '-A');
  r.g('commit', '-qm', 'the release');
  return { ...r, head: r.g('rev-parse', 'HEAD').trim() };
}

const openPr = (number, head, branch) => ({ number, head, state: 'OPEN', title: `feat: ours (#${number})`, branch });

async function onHost(work, host, { pr = 9, target = 'train/0.5.x' } = {}) {
  const { sh, calls } = shIn(work);
  const out = await inDir(work, () => releaseCar({ pr, target, train: 7, releaseDate: () => '2026-10-08', sh, host, tag: () => null, headWaitMs: 0, recordImpl: async () => ({ ok: true }), log: () => {} })).catch((error) => error);
  return { out, asked: calls.filter((x) => x[0] === 'gh' && (x[1] === 'pr' || /\/pulls\//.test(String(x[2])))) };
}

test('[1998-8e4a7b] on the fake host a car merges at its tested head, then its state and its own merge commit are read there, and no gh pr call reaches the runner', async () => {
  const c = car();
  const host = fakeHost({ prs: [openPr(9, c.head, 'feat/9-car')] });
  const { out, asked } = await onHost(c.work, host);
  assert.equal(out instanceof Error ? out.message : null, null);
  assert.deepEqual([asked, host.calls], [[], [['view', 9], ['field', 9, 'branch'], ['field', 9, 'head'], ['merge', 9, c.head], ['field', 9, 'state'], ['field', 9, 'mergeCommit']]]);
  const merged = host.field(9, 'mergeCommit');
  assert.ok(merged.ok && /^[0-9a-f]{40}$/.test(merged.value));
  assert.deepEqual([out.targetSha, out.head, host.field(9, 'state').value], [merged.value, c.head, 'MERGED'], "the target named by the PR's own merge commit");
});

test('[1998-8e4a7b] on the fake host the release into main is retitled with its version before the merge at its head', async () => {
  const r = release();
  const host = fakeHost({ prs: [openPr(10, r.head, 'train/0.9.98')] });
  const { out, asked } = await onHost(r.work, host, { pr: 10, target: 'main' });
  assert.equal(out instanceof Error ? out.message : null, null);
  const title = 'v0.1.11.0 feat: ours (#10)';
  assert.deepEqual([asked, host.calls], [[], [['view', 10], ['field', 10, 'branch'], ['field', 10, 'title'], ['setTitle', 10, title], ['field', 10, 'head'], ['merge', 10, r.head], ['field', 10, 'state'], ['field', 10, 'mergeCommit']]]);
  assert.deepEqual([host.field(10, 'title').value, out.targetSha], [title, host.field(10, 'mergeCommit').value]);
});

test("[1998-8e4a7b] on the fake host a car held for the owner's merge publishes its candidate on the PR's branch read there, and merges nothing", async () => {
  const c = car();
  const host = fakeHost({ prs: [openPr(9, c.head, 'feat/9-car')] });
  const { sh, calls } = shIn(c.work);
  const authority = authorityHold({ train: 7, env: { RT_QUALITY_OFF: '1' }, owners: null, onIssue: () => false, leases: async () => [] });
  const out = await inDir(c.work, () => releaseCar({ pr: 9, target: 'train/0.5.x', train: 7, sh, host, authority, recordImpl: async () => ({ ok: true }), log: () => {} }));
  assert.deepEqual([out.held?.ref, out.held?.candidate, host.calls], ['feat/9-car', c.head, [['view', 9], ['field', 9, 'branch']]]);
  assert.ok(calls.some((x) => x[0] === 'git' && x[1] === 'push' && x[3] === 'HEAD:refs/heads/feat/9-car'));
  assert.equal(host.field(9, 'state').value, 'OPEN');
});

const swap = (host, over) => Object.freeze({ ...host, ...over });
const refused = (op, error) => attempt(op, () => {
  throw error;
});

test("[1998-8e4a7b] on the fake host a merge refused, stopped or unanswered is said in today's words: nothing merged, issued, or merged after all", async () => {
  const moved = car();
  const ahead = fakeHost({ prs: [openPr(9, B, 'feat/9-car')] });
  const shown = swap(ahead, { view: () => ({ ok: true, value: { head: moved.head, branch: 'feat/9-car', title: 'feat: ours (#9)' } }), field: (pr, name) => (name === 'head' ? { ok: true, value: moved.head } : ahead.field(pr, name)) });
  const refusedRun = await onHost(moved.work, shown);
  assert.deepEqual([refusedRun.out.step, refusedRun.out.merged, refusedRun.out.message], ['push and merge', false, `push and merge: pull request #9's head is ${B}, not ${moved.head}`]);
  assert.equal(ahead.field(9, 'state').value, 'OPEN', 'nothing merged');

  const stopped = car();
  const late = await onHost(stopped.work, fakeHost({ prs: [openPr(9, stopped.head, 'feat/9-car')], fail: { merge: 'timeout' } }));
  assert.deepEqual([late.out.merged, late.out.message], ['issued', 'push and merge: merge did not finish in time and was stopped; PR #9 reads OPEN after it']);

  const blind = car();
  const failing = fakeHost({ prs: [openPr(9, blind.head, 'feat/9-car')], fail: { merge: 'error' } });
  const unread = await onHost(blind.work, swap(failing, { field: (pr, name) => (name === 'state' ? refused('field', new Error('HTTP 502')) : failing.field(pr, name)) }));
  assert.deepEqual([unread.out.merged, unread.out.message], ['issued', "push and merge: the merge answered with an error and the PR's state is unreadable (merge failed)"]);

  const lost = car();
  const landed = fakeHost({ prs: [openPr(9, lost.head, 'feat/9-car')] });
  const answer = await onHost(lost.work, swap(landed, { merge: (pr, head) => (landed.merge(pr, head), refused('merge', new Error('HTTP 502'))) }));
  assert.deepEqual([answer.out.targetSha, answer.asked], [landed.field(9, 'mergeCommit').value, []], 'the merge landed though its answer was lost: the queue went on');
});

test("[1998-8e4a7b] the touches check reads the other cars' pull requests and their files on the fake host, a rename's old path too", () => {
  const host = fakeHost({
    prs: [
      { ...openPr(50, A, 'feat/5-five'), files: [{ path: 'train/a.mjs', previous: 'train/old-a.mjs' }] },
      { ...openPr(60, B, 'renamed-by-hand'), title: 'Six by its title (#6)', files: [{ path: 'train/b.mjs' }] },
      { ...openPr(9, C, 'feat/9-car'), files: [{ path: 'train/a.mjs' }] },
    ],
  });
  const sh = (cmd, args) => (cmd === 'gh' && /\/sub_issues/.test(args[1]) ? '[5, 6, 9]' : assert.fail(`the runner was asked ${cmd} ${args.join(' ')}`));
  const status = { 5: 'In Progress', 6: 'Ready for Deployment' };
  const check = (files, on = host) => touchesCheck({ pr: 9, issue: 9, train: 7, target: null, files, sh, readStatusImpl: (n) => ({ status: status[n] ?? 'Todo' }), host: on, hot: [], release: { list: [] } });
  assert.throws(() => check(['train/old-a.mjs', 'train/b.mjs']), { message: /^the touches check holds PR #9: it shares files with #5 \(In Progress, PR #50\): train\/old-a\.mjs, a car still in progress\. / });
  assert.deepEqual(host.calls, [['openPrs'], ['files', 50], ['files', 60]]);
  assert.deepEqual(check(['train/c.mjs']).overlaps, []);
  assert.throws(() => check(['train/c.mjs'], fakeHost({ fail: { openPrs: 'error' } })), { message: "the touches check could not read train #7's cars (openPrs failed): nothing was released; run the queue again" });
});
