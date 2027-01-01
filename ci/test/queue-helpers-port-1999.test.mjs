import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { fakeCi, fakeHost } from '../../lib/code-host/fake.mjs';
import { githubHost } from '../../lib/code-host/github/pr.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { publishReleases } from '../../train/queue-artifacts.mjs';
import { publishHead, treeTests } from '../../train/queue-ci.mjs';
import { prAtHead } from '../../train/queue-notes.mjs';

const HELPERS = ['train/queue-notes.mjs', 'train/queue-ci.mjs', 'train/queue-artifacts.mjs'];
const PR_OR_RELEASE_ARGV = /\[\s*['"`](?:pr|release)['"`]\s*,/;
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const LOOKUP = '`gh pr view 7 --json headRefName,headRefOid,title`';

const world = (o = {}) => ({
  prs: [
    { number: 7, head: A, state: 'OPEN', title: 'The helpers (#1999)', branch: 'feat/1999-queue-helpers-port' },
    { number: 8, head: '', state: 'OPEN', title: 'No head (#8)', branch: 'feat/8-x' },
    { number: 9, head: B, state: 'OPEN', title: 'No branch (#9)', branch: '' },
  ],
  ...o,
});

const gitOnly = (answers = {}) => {
  const asked = [];
  const sh = (cmd, args) => {
    assert.equal(cmd, 'git', `a helper on the port asked ${cmd} ${args.join(' ')}`);
    asked.push(args.join(' '));
    return answers[args[0]] ?? '';
  };
  return { asked, sh };
};

const messageOf = (fn) => {
  try {
    fn();
  } catch (error) {
    return error.message;
  }
  return assert.fail('it did not throw');
};

test('[1999-759ffa] the queue helpers make no gh pr or gh release call of their own', () => {
  for (const file of HELPERS) {
    const text = fs.readFileSync(path.join(systemRoot(), file), 'utf8');
    assert.deepEqual(text.split('\n').filter((l) => PR_OR_RELEASE_ARGV.test(l)), [], file);
    assert.doesNotMatch(text, /code-host\/github\//, file);
  }
  assert.ok(PR_OR_RELEASE_ARGV.test("sh('gh', ['pr', 'view', String(pr), '--json', PR_HEAD_FIELDS])"));
  assert.ok(PR_OR_RELEASE_ARGV.test("gh(['release', 'list', '--repo', repo])"));
});

test("[1999-e40419] prAtHead on the fake host: the head, an unread PR, one with no head commit and one at another head, each in today's words", () => {
  const { sh } = gitOnly({ 'rev-parse': 'feat/1999-queue-helpers-port\n' });
  assert.deepEqual(prAtHead({ pr: 7, sh, carHead: A, host: fakeHost(world()) }), { branch: 'feat/1999-queue-helpers-port', oid: A, title: 'The helpers (#1999)', local: 'feat/1999-queue-helpers-port' });
  const down = messageOf(() => prAtHead({ pr: 7, sh, carHead: A, host: fakeHost(world({ fail: { view: 'error' } })) }));
  assert.equal(down, `PR #7 could not be read (${LOOKUP}: view failed), so neither its head nor its car is known: nothing was released; run the queue again`);
  const headless = (host) => messageOf(() => prAtHead({ pr: 8, sh, carHead: A, host }));
  assert.match(headless(fakeHost(world())), /^PR #8 could not be read \(`gh pr view 8 --json headRefName,headRefOid,title` named no head commit\)/);
  assert.equal(headless(fakeHost(world())), headless(githubHost({ sh: () => JSON.stringify({ headRefName: 'feat/8-x', title: 'No head (#8)' }) })));
  assert.match(messageOf(() => prAtHead({ pr: 7, sh, carHead: B, host: fakeHost(world()) })), /^this checkout is at bbbbbbbbbbbb \(feat\/1999-queue-helpers-port\), and PR #7's head is aaaaaaaaaaaa/);
});

test('[1999-e40419] publishHead on the fake host pushes to the PR\'s own branch, and an empty or unread branch pushes nothing', () => {
  const host = fakeHost(world());
  const { asked, sh } = gitOnly();
  const run = { carHead: A, made: null, pushing: false };
  assert.equal(publishHead({ sh, pr: 7, head: A, run, host }), 'feat/1999-queue-helpers-port');
  assert.deepEqual([asked, run.pushing, host.calls], [['push origin HEAD:refs/heads/feat/1999-queue-helpers-port'], true, [['field', 7, 'branch']]]);
  const quiet = gitOnly();
  assert.equal(messageOf(() => publishHead({ sh: quiet.sh, pr: 9, head: B, run, host })), "PR #9's head branch reads empty: nothing was pushed");
  assert.equal(messageOf(() => publishHead({ sh: quiet.sh, pr: 7, head: A, run, host: fakeHost(world({ fail: { field: 'error' } })) })), 'field failed');
  assert.deepEqual(quiet.asked, []);
});

test("[1999-e40419] treeTests on the fake host reads the candidate's checks on its SHA alone: green goes on, red and unread stop", async () => {
  const source = { kind: 'ci', checks: ['test'], timeoutMinutes: 1, host: 'github' };
  const ci = async (o) => {
    let now = 0;
    const clock = { now: () => now, sleep: async (ms) => (now += ms) };
    const host = fakeHost(world());
    const checks = fakeCi(world(o));
    const said = [];
    const run = { carHead: A, made: null, pushing: false };
    const step = (_name, fn) => fn();
    const outcome = await treeTests({ read: () => source, cloudTests: () => assert.fail('a ci source takes no cloud run'), step, sh: gitOnly().sh, pr: 7, head: A, run, log: (l) => said.push(l), skipped: null, dryRun: false, clock, host, ci: checks }).then(
      () => 'goes on',
      (error) => error.message,
    );
    return { outcome, said, candidate: run.candidate, checked: checks.calls.filter(([op]) => op === 'checks').map(([, sha]) => sha) };
  };
  const green = await ci({ checks: { [A]: [{ name: 'test', state: 'passed' }], [B]: [{ name: 'test', state: 'failed' }] } });
  assert.deepEqual([green.outcome, green.candidate, [...new Set(green.checked)]], ['goes on', { sha: A, ref: 'feat/1999-queue-helpers-port' }, [A]]);
  assert.equal(green.said.at(-1), "== the product's CI passed on aaaaaaaa");
  const red = await ci({ checks: { [A]: [{ name: 'test', state: 'failed' }] } });
  assert.equal(red.outcome, "the candidate aaaaaaaaaaaa, published on feat/1999-queue-helpers-port, reads failed in the product's CI: on aaaaaaa: test failure");
  const unread = await ci({ fail: { checks: 'error' } });
  assert.match(unread.outcome, /reads missing in the product's CI: not settled after 1 min, the host could not be read: checks failed$/);
});

test('[1999-e40419] publishReleases on the fake host: a tag with only a draft release is due, a published one is not, and an unread list is said', () => {
  const tags = ['v0.7.3', 'v0.7.4', 'v0.7.5'].map((t, i) => `${String(i).repeat(40)}\trefs/tags/${t}`).join('\n');
  const { sh } = gitOnly({ 'ls-remote': `${tags}\n` });
  const publish = (releases, fail) => {
    const said = [];
    const host = fakeHost({ releases, fail });
    const done = publishReleases({ tag: 'v0.7.5', sh, log: (l) => said.push(l), repo: 'o/r', from: '/nowhere', gh: () => assert.fail('the release list is the port\'s'), host, first: '0.7.3' });
    return { done, said, calls: host.calls };
  };
  const listed = publish([{ tag: 'v0.7.3', draft: false }, { tag: 'v0.7.4', draft: true }]);
  assert.deepEqual([listed.done, listed.calls], [[], [['releases', 'o/r']]]);
  assert.deepEqual(listed.said.map((l) => l.match(/^!! the artifact of (v[\d.]+) was not published/)?.[1]), ['v0.7.5', 'v0.7.4']);
  const down = publish([], { releases: 'error' });
  assert.match(down.said[0], /^!! the releases from v0\.7\.3 before v0\.7\.5 were not checked for an artifact \(releases failed\); they stand: /);
});
