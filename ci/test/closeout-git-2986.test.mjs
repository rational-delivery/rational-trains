import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { ownGitEnv } from '../../lib/code-host/own-git.mjs';
import { conductorCommand, config } from '../../train/dispatch.mjs';
import { appMachine } from './fixtures/app-machine.mjs';

// protects: the App's git routing, push permissions and tmux environment (process); new files are required by #2986's locked-test contract
const WRITE = { contents: 'write' };
const WORKFLOWS = { ...WRITE, workflows: 'write' };

for (const address of [`git@github.com:${REPO}`, `ssh://git@github.com/${REPO}`]) {
  test(`[2986-80ea1f] a direct push to ${address} without .git uses the App`, async (t) => {
    const m = await appMachine(t);
    const sibling = `${address}-other.git`;
    m.git(m.checkout, 'remote', 'add', 'sibling', sibling);
    const env = ownGitEnv({ env: m.env, cwd: m.checkout });
    assert.equal(m.run(m.checkout, 'git', ['ls-remote', '--get-url', 'sibling'], env).stdout.trim(), sibling);
    const r = m.run(m.checkout, 'git', ['push', '-q', address, 'HEAD:refs/heads/feat/5-direct'], env);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(m.who(), ['app push']);
    assert.equal(m.git(m.remote.bare, 'rev-parse', 'feat/5-direct'), m.git(m.checkout, 'rev-parse', 'HEAD'));
  });
}

function pushRights(m, ...args) {
  const r = m.run(m.checkout, 'git', ['push', '-q', ...args], ownGitEnv({ env: m.env, cwd: m.checkout }));
  assert.equal(r.status, 0, r.stderr);
  const signed = m.remote.signedIn();
  assert.ok(signed.length, 'the remote received authentication');
  const rights = signed.map((s) => m.github.given(s.password));
  assert.ok(rights.every((r) => r), 'every request used an App token');
  m.remote.forget();
  return rights;
}

test('[2986-3ee248] a push with no explicit refspec uses remote.origin.push rather than HEAD', async (t) => {
  const m = await appMachine(t);
  m.git(m.checkout, 'switch', '-qc', 'ship/ci');
  m.commit(m.checkout, { [m.WORKFLOW]: 'on: pull_request\n' });
  m.git(m.checkout, 'switch', '-q', 'main');
  m.git(m.checkout, 'config', 'remote.origin.push', 'refs/heads/ship/ci:refs/heads/feat/5-configured');
  for (const rights of pushRights(m, 'origin')) assert.deepEqual(rights, WORKFLOWS);
  assert.equal(m.git(m.remote.bare, 'rev-parse', 'feat/5-configured'), m.git(m.checkout, 'rev-parse', 'ship/ci'));
});

test('[2986-3ee248] a wildcard push expands its sources before asking for workflow rights', async (t) => {
  const m = await appMachine(t);
  m.git(m.checkout, 'branch', 'ship/plain');
  m.git(m.checkout, 'switch', '-qc', 'ship/ci');
  m.commit(m.checkout, { [m.WORKFLOW]: 'on: pull_request\n' });
  m.git(m.checkout, 'switch', '-q', 'main');
  for (const rights of pushRights(m, 'origin', 'refs/heads/ship/*:refs/heads/shipped/*')) assert.deepEqual(rights, WORKFLOWS);
  assert.equal(m.git(m.remote.bare, 'rev-parse', 'shipped/ci'), m.git(m.checkout, 'rev-parse', 'ship/ci'));
  m.git(m.checkout, 'branch', 'clean/plain');
  for (const rights of pushRights(m, 'origin', 'refs/heads/clean/*:refs/heads/clean/*')) assert.deepEqual(rights, WRITE);
});

test('[2986-3ee248] a commit reachable only through upstream still brings a workflow to origin', async (t) => {
  const m = await appMachine(t);
  m.git(m.checkout, 'switch', '-qc', 'feat/5-ci');
  m.commit(m.checkout, { [m.WORKFLOW]: 'on: pull_request\n' });
  m.git(m.checkout, 'update-ref', 'refs/remotes/upstream/ci', 'HEAD');
  for (const rights of pushRights(m, 'origin', 'HEAD:refs/heads/feat/5-ci')) assert.deepEqual(rights, WORKFLOWS);
  m.commit(m.checkout, { 'plain.txt': 'no workflow change\n' });
  for (const rights of pushRights(m, 'origin', 'HEAD:refs/heads/feat/5-ci')) assert.deepEqual(rights, WRITE);
});

test('[2986-3ee248] a configured push containing only ordinary changes needs no workflow permission', async (t) => {
  const m = await appMachine(t);
  m.git(m.checkout, 'switch', '-qc', 'ship/plain');
  m.commit(m.checkout, { 'plain.txt': 'ordinary change\n' });
  m.git(m.checkout, 'switch', '-q', 'main');
  m.git(m.checkout, 'config', 'remote.origin.push', 'refs/heads/ship/plain:refs/heads/feat/5-plain');
  for (const rights of pushRights(m, 'origin')) assert.deepEqual(rights, WRITE);
});

test('[2986-9dc45c] a tmux server’s inherited GitHub authorization cannot sign in for the conductor', async (t) => {
  const m = await appMachine(t);
  const session = path.join(m.remote.dir, 'session');
  const ran = path.join(m.remote.dir, 'session-ran');
  fs.writeFileSync(session, `#!/bin/sh\ntouch '${ran}'\ngit fetch -q origin && git config --get-all http.https://other.invalid/.extraHeader\n`, { mode: 0o755 });
  const c = config({ ...m.env, DISPATCH_CHECKOUT: m.checkout, DISPATCH_CLAUDE: session });
  const words = conductorCommand(c, 5, '🟢', c.roles);
  const at = words.indexOf('bash');
  assert.ok(at >= 0);
  const other = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.https://other.invalid/.extraHeader', GIT_CONFIG_VALUE_0: 'Authorization: other-test-header' };
  const run = (pairs) => m.run(m.checkout, words[at], words.slice(at + 1), { ...m.shell, ...pairs });
  const safe = run(other);
  assert.deepEqual([safe.status, safe.stdout], [0, 'Authorization: other-test-header\n'], safe.stderr);
  assert.deepEqual(m.who(), ['app fetch']);
  fs.rmSync(ran);
  const poisoned = run({ ...other, GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_1: 'http.https://github.com/.extraHeader', GIT_CONFIG_VALUE_1: 'Authorization: Basic cGVyc29uOnRoZWlycw==' });
  if (poisoned.status === 0) {
    assert.equal(poisoned.stdout, 'Authorization: other-test-header\n');
    assert.deepEqual(m.who(), ['app fetch']);
  } else {
    assert.match(poisoned.stderr, /[Aa]uthorization|extraheader/i, 'a refusal explains the inherited authorization');
    assert.equal(fs.existsSync(ran), false, 'a refused environment starts no session command');
    assert.deepEqual(m.who(), []);
  }
});
