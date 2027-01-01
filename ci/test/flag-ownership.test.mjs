import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { collect, compareFlags, flagsFromSource, forUpload, REGISTRY } from '../flag-context.mjs';

const ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const registry = (flags) => `/** the registry */\nexport const FLAGS = ${JSON.stringify(flags, null, 2)};\n\nexport const flagNames = () => Object.keys(FLAGS);\n`;
const A = { default: true, owner: '#500', train: '#504', removal: 'later' };
const B = { default: true, owner: '#606', removal: 'with A' };

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flag-context-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, env: ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = (flags) => {
    fs.mkdirSync(path.join(dir, path.dirname(REGISTRY)), { recursive: true });
    fs.writeFileSync(path.join(dir, REGISTRY), registry(flags));
  };
  const commit = (message) => {
    git('add', '-A');
    git('commit', '-q', '-m', message);
  };
  git('init', '-q', '-b', 'main');
  return { dir, git, write, commit };
}

const askStub = (answers) => (name) => {
  if (answers[name] === undefined) throw new Error(`no answer for ${name}`);
  return answers[name];
};
const TRAIN_BODY = '**Version:** 0.5.9. The train branch is `train/0.5.9`.\n\n## Before the start: the owner\'s go\n\n- [x] **Flags removed:** launch-b (#606)\n- [ ] Flags changed: launch-a (#500)\n\n## Authority\n';

test('a car: its train branch at the merge base, and the train issue', () => {
  const r = repo();
  r.write({ 'launch-a': A, 'launch-b': B });
  r.commit('main');
  r.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  r.git('checkout', '-q', '-b', 'train/0.5.9');
  fs.writeFileSync(path.join(r.dir, 'other.txt'), 'a car before\n');
  r.commit('a car');
  r.git('update-ref', 'refs/remotes/origin/train/0.5.9', 'HEAD');
  r.git('checkout', '-q', '-b', 'feat/1-x');
  r.write({ 'launch-a': A });
  r.commit('remove launch-b');
  r.git('checkout', '-q', 'train/0.5.9');
  r.write({ 'launch-b': B });
  r.commit('remove launch-a');
  r.git('update-ref', 'refs/remotes/origin/train/0.5.9', 'HEAD');
  r.git('checkout', '-q', 'feat/1-x');

  const issues = [{ number: 5, body: 'a car of train 0.5.9, Version: see #999' }, { number: 999, body: TRAIN_BODY }];
  const ctx = collect({ cwd: r.dir, env: {}, ask: askStub({ issues }) });
  assert.equal(ctx.branch, 'feat/1-x');
  assert.equal(ctx.base.ref, 'origin/train/0.5.9');
  assert.match(ctx.base.from, /nearest/);
  assert.deepEqual(Object.keys(ctx.base.flags), ['launch-a', 'launch-b'], 'the merge base, not the moved tip');
  assert.deepEqual(ctx.base.flags['launch-a'], { default: true, owner: '#500', train: '#504' }, 'the guarded fields only');
  assert.deepEqual(ctx.train, { issue: 999, version: '0.5.9', from: 'train/0.5.9' });
  assert.deepEqual(ctx.approvals, { source: 'train #999', removed: ['launch-b'], changed: [], unticked: { removed: [], changed: ['launch-a'] } });
  const head = flagsFromSource(fs.readFileSync(path.join(r.dir, REGISTRY), 'utf8'));
  assert.deepEqual(compareFlags({ base: ctx.base.flags, head, approvals: ctx.approvals, train: 999 }).problems, []);

  const pr = { number: 42, base: 'train/0.5.9', body: '- [x] Flags removed: launch-a (#500)', state: 'OPEN' };
  const withPr = collect({ cwd: r.dir, env: {}, ask: askStub({ issues, ownPr: pr }) });
  assert.equal(withPr.base.from, 'PR #42');
  assert.equal(withPr.approvals.source, 'train #999');
  assert.deepEqual(forUpload(withPr).pr, { number: 42, base: 'train/0.5.9', state: 'OPEN' }, 'the body stays on this machine');

  const twice = collect({ cwd: r.dir, env: {}, ask: askStub({ issues: [{ number: 1, body: TRAIN_BODY }, { number: 2, body: TRAIN_BODY }] }) });
  assert.match(twice.approvals.error, /#1, #2 all say Version 0\.5\.9/);
  const down = collect({ cwd: r.dir, env: {}, ask: askStub({}) });
  assert.ok(down.approvals.error, 'the host down');
  assert.deepEqual(Object.keys(down.base.flags), ['launch-a', 'launch-b'], 'git alone still gives the base');

  const named = collect({ cwd: r.dir, env: { RT_TRAIN: '#999' }, ask: askStub({ issue: { body: TRAIN_BODY } }) });
  assert.equal(named.approvals.source, 'train #999');
  const wrong = collect({ cwd: r.dir, env: { RT_TRAIN: '707' }, ask: askStub({ issue: { body: '**Version:** 0.5.2' } }) });
  assert.match(wrong.approvals.error, /says Version 0\.5\.2, but this is train\/0\.5\.9/);
  fs.rmSync(r.dir, { recursive: true, force: true });
});

test('a hotfix: the PR body; a base with no registry; no checkout', () => {
  const r = repo();
  fs.writeFileSync(path.join(r.dir, 'README'), 'before the registry\n');
  r.commit('before');
  r.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  r.git('checkout', '-q', '-b', 'fix/2-y');
  r.write({ 'launch-a': A });
  r.commit('a flag');
  const early = collect({ cwd: r.dir, env: {}, ask: askStub({}) });
  assert.equal(early.base.ref, 'origin/main');
  assert.equal(early.base.registry, false);
  assert.deepEqual(early.base.flags, {});
  assert.equal(early.train, null);
  assert.match(early.approvals.error, /outside a train, and no PR/);

  r.git('checkout', '-q', 'main');
  r.write({ 'launch-a': A });
  r.commit('the flag on main');
  r.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  r.git('checkout', '-q', '-b', 'fix/3-z');
  r.write({});
  r.commit('remove it');
  const pr = { number: 43, base: 'main', body: '## Why\n\n- [x] Flags removed: launch-a (#500)\n', state: 'OPEN' };
  const hotfix = collect({ cwd: r.dir, env: {}, ask: askStub({ ownPr: pr }) });
  assert.deepEqual(hotfix.approvals, { source: 'PR #43', removed: ['launch-a'], changed: [], unticked: { removed: [], changed: [] } });
  assert.deepEqual(compareFlags({ base: hotfix.base.flags, head: {}, approvals: hotfix.approvals }).problems, []);
  fs.rmSync(r.dir, { recursive: true, force: true });

  const nowhere = fs.mkdtempSync(path.join(os.tmpdir(), 'flag-context-none-'));
  assert.match(collect({ cwd: nowhere, env: {}, ask: askStub({}) }).base.error, /not a git checkout/);
  fs.rmSync(nowhere, { recursive: true, force: true });
});
