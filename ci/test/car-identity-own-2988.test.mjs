// @ts-check
// This repository's own train/car-identity.mjs, started as a command (#2988). Its own file: github-app-car-2964.test.mjs runs a copy
// of the system, whose coverage is not this file's, and git starts the helper and the hook with an environment that measures nothing.
// closeout-2988.test.mjs, the car's locked test, holds the plain cases; these are the ones beside them, over the App's own stand-in.
import { FAKE, REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { appMachine, ORIGIN } from './fixtures/app-machine.mjs';

const SELF = fileURLToPath(new URL('../../train/car-identity.mjs', import.meta.url));
const CAR = { contents: 'write', pull_requests: 'write', issues: 'write', checks: 'read', actions: 'read' };
const RIGHTS = JSON.stringify({ code: 'write', prs: 'write', issues: 'write', checks: 'read', runs: 'read' });
const BRANCH = 'fix/5-x';
const SHA = 'a'.repeat(40);
const NONE = '0'.repeat(40);
const DUMP = ['node', '-e', 'process.stdout.write(JSON.stringify(process.env))'];

/** A `gh` that says #5 rides in train #9, whose plan names the workflow. @param {string} bin @param {string} workflow */
const ghInto = (bin, workflow) => fs.writeFileSync(path.join(bin, 'gh'), `#!/usr/bin/env node
const repository = { nameWithOwner: ${JSON.stringify(REPO)} };
const train = { data: { repository: { issue: { repository, parent: { number: 9, repository } } } } };
const plan = { body: '| # | car | depends on | touches | developer effort | status |\\n|---|---|---|---|---|---|\\n| 1 | #5: a car | — | \`${workflow}\` | high | ⏳ |\\n' };
process.stdout.write(JSON.stringify(process.argv.slice(2).join(' ').includes('parent {') ? train : plan));
`, { mode: 0o755 });

/** A product's checkout on a car's branch, its factory with an App, and this repository's own command over it. @param {import('node:test').TestContext} t */
async function lane(t) {
  const m = await appMachine(t);
  m.git(m.checkout, 'switch', '-qc', BRANCH);
  const [bin, tmp, file] = ['gh-bin', 'tmp', 'car-token'].map((name) => path.join(m.remote.dir, name));
  for (const dir of [bin, tmp]) fs.mkdirSync(dir);
  ghInto(bin, m.WORKFLOW);
  fs.writeFileSync(file, 'a-person-wrote-it\n', { mode: 0o600 });
  const env = { ...m.env, RT_GCP_PROJECT: 'none', RT_BOARD_NUMBER: 'none', TMPDIR: tmp, PATH: `${bin}${path.delimiter}${m.env.PATH}` };
  const identity = (/** @type {string[]} */ args, { input = '', by = env } = {}) => spawnSync(process.execPath, [SELF, ...args], { cwd: m.checkout, env: by, input, encoding: 'utf8', timeout: 120_000 });
  return {
    ...m, file, env, identity,
    car: (/** @type {string[]} */ ...command) => identity(['run', '--', ...command]),
    /** The homes the commands left behind. */
    left: () => fs.readdirSync(tmp).filter((name) => name.startsWith('car-identity-')),
  };
}

// protects: git given a token for another host, or a dead one again, and a lane whose helper leaves git to ask the person (process)
test("[2988-89d39b] git's helper gives the car's token alone, and one that GitHub refused to nobody again", async (t) => {
  const m = await lane(t);
  const asks = (more = '', host = 'github.com') => `protocol=https\nhost=${host}\npath=${REPO}.git\n${more}\n`;
  const helper = (/** @type {string} */ action, input = asks(), { more = ['--found', JSON.stringify({ RT_GITHUB_APP_FILE: m.github.file })], by = m.env } = {}) => {
    const r = m.identity(['credential', '--repo', REPO, '--host', 'github.com', '--rights', RIGHTS, ...more, action], { input, by });
    assert.equal(r.status, 0, r.stderr);
    return r;
  };
  const password = () => String(/^username=x-access-token\npassword=(.*)\n$/.exec(helper('get').stdout)?.[1]);
  const first = password();
  assert.deepEqual([m.github.given(first), password()], [CAR, first], 'the rights on its command line, asked for once');
  assert.equal(helper('erase', asks(`password=${first}\n`)).stdout, '');
  assert.notEqual(password(), first);

  const away = helper('get', asks('', 'code.example'));
  assert.equal(away.stdout, 'quit=1\n');
  assert.match(away.stderr, /^car identity: refused: https:\/\/code\.example\/.* is not https:\/\/github\.com\//);
  for (const [action, out] of [['get', 'quit=1\n'], ['erase', '']]) {
    const r = helper(action, asks(), { more: [], by: m.shell });
    assert.deepEqual([r.stdout, r.stderr], [out, 'car identity: the factory has no account of its own on github.com\n']);
  }
});

// protects: a push of a tag, of a deletion or to another repository, and the repository's own hook given other words than git's (process)
test("[2988-89d39b] the push hook refuses what is not the car's before the repository's own, which has git's words and the last one", async (t) => {
  const m = await lane(t);
  const [hooks, seen] = ['hooks', 'seen'].map((name) => path.join(m.remote.dir, name));
  fs.mkdirSync(hooks);
  const own = (/** @type {string} */ body) => fs.writeFileSync(path.join(hooks, 'pre-push'), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  const push = (/** @type {string} */ input, to = ['origin', ORIGIN]) => m.identity(['pre-push', '--repo', REPO, '--host', 'github.com', '--chain', hooks, ...to], { input });
  const mine = `refs/heads/${BRANCH} ${SHA} refs/heads/${BRANCH} ${NONE}\n`;

  own(`touch '${seen}'`);
  const other = `https://github.com/${FAKE.repoOwner}/other`;
  for (const [input, why, to] of /** @type {[string, RegExp, string[]?][]} */ ([
    [`x ${SHA} refs/heads/train/0.5.9 ${NONE}\n`, /a train branch the queue's/],
    [`x ${SHA} refs/tags/v9 ${NONE}\n`, /never a tag or another ref/],
    [`(delete) ${NONE} refs/heads/${BRANCH} ${SHA}\n`, /a car deletes no branch/],
    [mine, /other is not example-owner\/example-repo, the one repository/, ['origin', other]],
    [mine, /other is not example-owner\/example-repo, the one repository/, [other]],
    [mine, / is not example-owner\/example-repo, the one repository/, []],
  ])) {
    const r = push(input, to);
    assert.equal(r.status, 1, String(why));
    assert.match(r.stderr, why);
  }
  assert.equal(fs.existsSync(seen), false, 'a refused push reaches no other hook');

  own(`{ echo "$*"; cat; } > '${seen}'`);
  assert.equal(push(mine).status, 0);
  assert.equal(fs.readFileSync(seen, 'utf8'), `origin ${ORIGIN}\n${mine}`);
  own('kill -9 $$');
  assert.equal(push(mine).status, 1, 'one that was stopped lets nothing through');
});

// protects: a token GitHub gives the right to change a workflow with no plan that names one, or a plan read for no car (process)
test('[2988-89d39b] GitHub gives the token the right to a workflow for the car whose plan names it, and for no other branch', async (t) => {
  const m = await lane(t);
  m.commit(m.checkout, { [m.WORKFLOW]: 'on: pull_request\n' });
  const given = () => {
    const r = m.car(...DUMP);
    assert.deepEqual([r.status, r.stderr], [0, '']);
    return m.github.given(JSON.parse(r.stdout).GH_TOKEN);
  };
  assert.deepEqual(given(), { ...CAR, workflows: 'write' });
  m.git(m.checkout, 'switch', '-qc', 'no-issue-of-a-train');
  assert.deepEqual(given(), CAR);
});

// protects: an ssh alias of origin's the lane cannot reach, the repository's own hook lost, and a lane's home left with its hooks (process)
test("[2988-89d39b] a command runs under the lane's own git, which reaches origin by an alias too, and leaves nothing behind", async (t) => {
  const m = await lane(t);
  const pairs = () => {
    const env = JSON.parse(m.car(...DUMP).stdout);
    return Array.from({ length: Number(env.GIT_CONFIG_COUNT) }, (_, i) => `${env[`GIT_CONFIG_KEY_${i}`]}=${env[`GIT_CONFIG_VALUE_${i}`]}`).filter((p) => !p.startsWith('core.hooksPath='));
  };
  const plain = pairs();
  m.git(m.checkout, 'remote', 'set-url', 'origin', `github-work:${REPO}.git`);
  const aliased = pairs();
  assert.deepEqual(aliased.filter((p) => !plain.includes(p)), [`url.${ORIGIN}.insteadOf=github-work:${REPO}.git`], "the factory's way to origin");
  assert.deepEqual(aliased.filter((p) => p.startsWith('credential.https:')), [], "never its helper, which gives the App's own rights");

  const ran = m.car('sh', '-c', 'cat "$(git config core.hooksPath)/pre-push"; git config user.email');
  assert.equal(ran.status, 0, ran.stderr);
  assert.ok(ran.stdout.includes(`--repo '${REPO}' --host 'github.com' --chain '${path.join(m.checkout, '.git/hooks')}' "$@"\nperson@example.invalid\n`), ran.stdout);

  m.git(m.checkout, 'config', 'core.hooksPath', "it's here");
  const quoted = m.car(...DUMP);
  assert.deepEqual([quoted.status, quoted.stdout], [1, '']);
  assert.match(quoted.stderr, /has a quote in it, which git's helper line cannot carry/);
  assert.deepEqual(m.left(), [], 'nor does one that did not start');
});

// protects: a token a person wrote passed over for the App's (process)
test("[2988-89d39b] a token a person wrote is the car's, and nothing is asked of the App", async (t) => {
  const m = await lane(t);
  const r = m.identity(['run', '--', ...DUMP], { by: { ...m.env, RT_CAR_TOKEN_FILE: m.file } });
  assert.equal(r.status, 0, r.stderr);
  const env = JSON.parse(r.stdout);
  assert.deepEqual([env.GH_TOKEN, m.github.asked()], ['a-person-wrote-it', []]);
  assert.ok(Object.values(env).some((v) => v.includes(`--token-file '${m.file}'`)));
});
