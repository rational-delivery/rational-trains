import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { stateRoot } from '../../lib/files.mjs';
import { tryHold } from '../../lib/lock.mjs';
import { pollUntil } from '../../lib/supervise.mjs';
import { BRANCH, copyOn, DECIDED, elsewhere, git, HEALTH, product, PRODUCT, QUEUED, SYSTEM } from './fixtures/updated-product.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'update-permission-2710-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

fs.writeFileSync(path.join(SYSTEM, 'ci/cloud-test.sh'), '#!/bin/sh\nexit 0\n');
const VERIFY = path.join(SYSTEM, 'quality/prod-verify.mjs');
fs.writeFileSync(VERIFY, fs.readFileSync(VERIFY, 'utf8').replace(/^(#!.*\n)?/, "$1if (process.argv[1]?.endsWith('prod-verify.mjs')) process.exit(0);\n"));
git(SYSTEM, 'commit', '-qam', 'the cloud run and the verify stood in');
git(SYSTEM, 'tag', '-f', '-a', 'v0.3.0', '-m', '0.3.0');

/** The forge as the `gh` command, which the queue's own process runs: merged is what the origin's main holds. */
const GH = `#!/usr/bin/env node
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const at = JSON.parse(process.env.STAND_IN);
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();
const args = process.argv.slice(2);
const say = (text) => process.stdout.write(text + '\\n');
const url = args.find((a) => a.startsWith('repos/'));
const merged = () => spawnSync('git', ['merge-base', '--is-ancestor', 'refs/heads/' + at.branch, 'refs/heads/main'], { cwd: at.origin }).status === 0;
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
if (url && url.endsWith('/git/matching-refs/tags/v')) say('refs/tags/v0.1.0\\nrefs/tags/v0.3.0');
else if (url) say(git(at.system, 'show', /ref=(v[\\d.]+)$/.exec(url)[1] + ':CHANGELOG.md'));
else if (args[1] === 'create') {
  fs.writeFileSync(at.opened, '');
  say('https://github.com/' + at.repo + '/pull/7');
} else if (!fs.existsSync(at.opened)) {
  process.stderr.write('no pull requests found for branch "' + args[2] + '"\\n');
  process.exit(1);
} else if (args[1] === 'merge') {
  const tmp = fs.mkdtempSync(at.tmp);
  git(tmp, 'clone', '-q', at.origin, '.');
  git(tmp, 'merge', '-q', '--no-ff', '-m', 'Merge', 'origin/' + at.branch);
  git(tmp, 'push', '-q', 'origin', 'main');
} else if (args[1] === 'view') {
  const view = { number: 7, state: merged() ? 'MERGED' : 'OPEN', url: 'https://github.com/' + at.repo + '/pull/7', title: 'the update', headRefName: at.branch, baseRefName: 'main', headRefOid: git(at.origin, 'rev-parse', 'refs/heads/' + at.branch), mergeCommit: { oid: git(at.origin, 'rev-parse', 'main') } };
  const jq = flag('--jq');
  if (jq) say(String(jq.slice(1).split('.').reduce((v, k) => v[k], view)));
  else say(JSON.stringify(Object.fromEntries(flag('--json').split(',').map((k) => [k, view[k]]))));
} else if (args[1] !== 'comment' && args[1] !== 'edit') {
  process.stderr.write('gh: unexpected ' + args.join(' ') + '\\n');
  process.exit(1);
}
`;

/** One run of the updater with its own queue, spawned as it is; at the merge it waits until the test has the release lock. */
const UPDATER = `import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
const at = JSON.parse(process.env.STAND_IN);
const { update } = await import(at.update);
const { runCommand } = await import(at.trial);
const ok = (stdout) => ({ status: 0, stdout, stderr: '' });
const run = (cmd, args, options) => {
  const tool = String(args[0]);
  if (tool.endsWith('train/deployment.mjs')) return ok('  ✅ gh logged in\\n');
  if (tool.endsWith('ci/system-smoke.mjs')) return ok('system smoke: ok, 7 checks\\n');
  if (tool.endsWith('train/update-health.mjs')) return ok(JSON.stringify(at.health) + '\\n');
  return runCommand(cmd, args, options);
};
const nap = new Int32Array(new SharedArrayBuffer(4));
const log = (line) => {
  console.log(line);
  if (line !== 'stage: merge') return;
  fs.writeFileSync(at.atMerge, '');
  for (const end = Date.now() + 120_000; !fs.existsSync(at.lockHeld); Atomics.wait(nap, 0, 0, 20)) if (Date.now() > end) throw new Error('the test never took the release lock');
};
process.exitCode = await update({
  root: at.root, home: process.env.HOME, env: process.env, deployment: null, from: at.system, json: true, sync: () => null, run, log,
  gh: (args) => execFileSync(at.gh, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }),
  ask: () => { throw new Error('a question was asked'); },
  ...at.answer,
});
`;

const moduleAt = (rel) => new URL(rel, import.meta.url).href;

/**
 * An update whose release queue waits for the machine's lock, which the test holds while `meanwhile` changes main.
 * @param {import('node:test').TestContext} t @param {object} answer @param {(p: ReturnType<typeof product>) => void} [meanwhile]
 */
async function heldAtTheLock(t, answer, meanwhile = () => {}) {
  const p = product([QUEUED, DECIDED]);
  const bin = fs.mkdtempSync(path.join(dir, 'bin-'));
  const [gh, updater, atMerge, lockHeld, waiting, opened] = ['gh', 'updater.mjs', 'at-merge', 'lock-held', 'waiting', 'opened'].map((n) => path.join(bin, n));
  fs.writeFileSync(gh, GH, { mode: 0o755 });
  fs.writeFileSync(updater, UPDATER);
  if (process.platform === 'linux') {
    const flock = execFileSync('sh', ['-c', 'command -v flock'], { encoding: 'utf8' }).trim();
    fs.writeFileSync(path.join(bin, 'flock'), `#!/bin/sh\ncase "$*" in *release.lock*--locked*) : > '${waiting}' ;; esac\nexec '${flock}' "$@"\n`, { mode: 0o755 });
  }
  const standIn = {
    origin: p.origin, system: SYSTEM, repo: PRODUCT, branch: BRANCH, root: p.repo, gh, opened, atMerge, lockHeld, answer, health: HEALTH.passed,
    tmp: path.join(p.base, 'merge-'), update: moduleAt('../../train/update.mjs'), trial: moduleAt('../../train/update-trial.mjs'),
  };
  const child = spawn(process.execPath, [updater], { cwd: p.base, env: { ...p.env, PATH: `${bin}${path.delimiter}${p.env.PATH}`, STAND_IN: JSON.stringify(standIn) }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (err += d));
  let code = null;
  const closed = once(child, 'close').then(([c]) => (code = c ?? 'killed'));
  let fd = null;
  const release = () => {
    if (fd !== null) fs.closeSync(fd);
    fd = null;
  };
  t.after(async () => {
    if (code === null) process.kill(-child.pid, 'SIGKILL');
    release();
    await closed;
  });
  const reached = async (what, seen) => {
    await pollUntil(async () => (seen() || code !== null ? true : null), { timeoutMs: 120_000, everyMs: 20 });
    assert.ok(seen() && code === null, `${what} was not reached:\n${out}\n${err}`);
  };
  await reached('the merge', () => fs.existsSync(atMerge));
  fs.mkdirSync(stateRoot(p.home), { recursive: true });
  fd = tryHold(path.join(stateRoot(p.home), 'release.lock'));
  assert.notEqual(fd, null, 'the release lock is free for the test to take');
  fs.writeFileSync(lockHeld, '');
  await reached("the queue's wait for its lock", () => fs.existsSync(waiting) || out.includes('the release lock is held'));
  meanwhile(p);
  release();
  await pollUntil(async () => code, { timeoutMs: 180_000, everyMs: 20 });
  assert.notEqual(code, null, `the update did not end:\n${out}\n${err}`);
  const text = `${out}\n${err}`;
  return { p, code, text, outcome: JSON.parse(out.trim().split('\n').at(-1)), merged: copyOn(p, 'main') === '0.3.0' };
}

const takenBack = (p) => elsewhere(p, 'main', 'RT_AUTOPILOT=soft');

// protects: [2710-8cea94] a release merged with nobody at the terminal after its owner took the permission back (process)
test("[2710-8cea94] a permission taken back on origin/main while the queue waits for its lock stops the merge, and the update's state is waiting with the reason", { timeout: 420_000 }, async (t) => {
  const r = await heldAtTheLock(t, { unattended: true }, takenBack);
  assert.equal(r.merged, false, `merged with the permission taken back:\n${r.text}`);
  assert.deepEqual([r.outcome.state, r.outcome.stage, r.outcome.pr], ['waiting', 'merge', 7], r.text);
  assert.match(r.outcome.why, /RT_AUTOPILOT=soft/, r.text);
});

// protects: [2710-5cfe1e] a person's own yes asked again, or a permission that stands read as taken back (process)
test("[2710-5cfe1e] a person's own yes, and a permission that stands, merge as before", { timeout: 420_000 }, async (t) => {
  for (const [who, answer, meanwhile] of [['a permission that stands', { unattended: true }], ["a person's --yes", { yes: true }, takenBack]]) {
    const r = await heldAtTheLock(t, answer, meanwhile);
    assert.deepEqual([r.merged, r.code, r.outcome.state], [true, 0, 'updated'], `${who}:\n${r.text}`);
  }
});
