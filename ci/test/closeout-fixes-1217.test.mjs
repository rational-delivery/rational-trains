import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { collect as flagContext } from '../flag-context.mjs';
import { MIGRATIONS } from '../../lib/update-migrations.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { refreshTw, twPlaces } from '../../train/machine.mjs';
import { MACHINE } from '../../train/update-migrate.mjs';

const made = [];
after(() => made.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const tmp = () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1217-')));
  made.push(dir);
  return dir;
};

const code = fs.readFileSync(path.join(systemRoot(), 'ci/cloud-test.sh'), 'utf8').split('\n').filter((l) => !/^\s*#/.test(l));
const BRANCH_BLOCK = [...code.slice(code.findIndex((l) => l.startsWith('if [ -n "${RT_RUN_BRANCH')), code.indexOf('branch=${branch:-detached}') + 1), code.find((l) => l.startsWith('branch_tag='))];

/** cloud-test.sh's own lines that name the run's branch, run in a detached checkout. @param {Record<string, string>} env */
function runBranch(env) {
  const dir = tmp();
  const g = (/** @type {string[]} */ ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, stdio: 'ignore' });
  g('init', '-q', '-b', 'main');
  g('commit', '-q', '--allow-empty', '-m', 'one');
  g('checkout', '-q', '--detach');
  fs.writeFileSync(path.join(dir, 'branch.sh'), `set -euo pipefail\n${BRANCH_BLOCK.join('\n')}\nprintf '%s %s' "$branch" "$branch_tag"\n`);
  const outer = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== 'RT_RUN_BRANCH'));
  return spawnSync('bash', ['branch.sh'], { cwd: dir, encoding: 'utf8', env: { ...outer, ...env } });
}

// protects: a detached run takes its caller's branch for its record and its cache's name, and refuses a name git would not take
test("#1217 cloud-test.sh names a detached run by RT_RUN_BRANCH, else detached, and refuses a name that is no branch's", () => {
  assert.ok(BRANCH_BLOCK.length >= 6 && BRANCH_BLOCK.every(Boolean), BRANCH_BLOCK.join('\n'));
  assert.equal(runBranch({ RT_RUN_BRANCH: 'train/0.7.29' }).stdout, 'train/0.7.29 train-0.7.29');
  assert.equal(runBranch({}).stdout, 'detached detached');
  const bad = runBranch({ RT_RUN_BRANCH: 'train/0.7.29~1' });
  assert.equal(bad.status, 64);
  assert.match(bad.stderr, /RT_RUN_BRANCH=train\/0\.7\.29~1 is not a branch name/);
});

const H = 'h'.repeat(40);
const MAIN = 'b'.repeat(40);
const TRAIN = 't'.repeat(40);
/** A detached HEAD on train/0.7.29's tip, 5 commits ahead of main and 0 of the train branch. @param {string[]} args */
const git = (args) => {
  const a = args.join(' ');
  const answers = {
    'branch --show-current': '',
    'rev-parse HEAD': H,
    'for-each-ref --format=%(refname:short) refs/remotes/origin/main refs/remotes/origin/train/': 'origin/main\norigin/train/0.7.29',
    'rev-list --count origin/main..HEAD': '5',
    'rev-list --count origin/train/0.7.29..HEAD': '0',
    'rev-parse --verify origin/main^{commit}': MAIN,
    'rev-parse --verify origin/train/0.7.29^{commit}': TRAIN,
    [`merge-base HEAD ${MAIN}`]: 'c'.repeat(40),
    [`merge-base HEAD ${TRAIN}`]: H,
  };
  if (a in answers) return answers[/** @type {keyof typeof answers} */ (a)];
  if (args[0] === 'cat-file') throw new Error('no registry at the merge base');
  throw new Error(`unexpected git ${a}`);
};
const ask = (/** @type {string} */ name) => {
  if (name === 'ownPr') throw new Error('no pull requests found for branch');
  throw new Error(`unexpected read ${name}`);
};

// protects: the flag context of a detached train run compares the train with main, never with itself
test('#1217 the flag context takes RT_RUN_BRANCH where HEAD names no branch, so a train ref compares with main', () => {
  const detached = flagContext({ env: {}, git, ask, withApprovals: false });
  assert.deepEqual([detached.branch, detached.base.ref, detached.base.mergeBase], [null, 'origin/train/0.7.29', H], 'before #1217: the train against itself');
  const train = flagContext({ env: { RT_RUN_BRANCH: 'train/0.7.29' }, git, ask, withApprovals: false });
  assert.deepEqual([train.branch, train.base.ref, train.base.from, train.base.mergeBase, train.train?.version], ['train/0.7.29', 'origin/main', 'a train branch releases into main', 'c'.repeat(40), '0.7.29']);
  const both = flagContext({ env: { RT_RUN_BRANCH: 'train/0.7.29', RT_FLAG_BASE: 'origin/main' }, git, ask, withApprovals: false });
  assert.deepEqual([both.branch, both.base.ref, both.base.from], ['train/0.7.29', 'origin/main', 'RT_FLAG_BASE']);
});

const SOURCE = fs.readFileSync(path.join(systemRoot(), 'train/watch/tw'));

/** A HOME whose tw is as `kind` says: this system's linked copy, stale or current, a person's own, or none. @param {'stale' | 'current' | 'foreign' | 'none'} kind */
function homeWith(kind) {
  const home = tmp();
  const p = twPlaces(home);
  if (kind === 'none') return { home, p };
  fs.mkdirSync(path.dirname(p.link), { recursive: true });
  if (kind === 'foreign') {
    fs.writeFileSync(path.join(home, 'my-tw'), 'my own\n', { mode: 0o755 });
    fs.symlinkSync(path.join(home, 'my-tw'), p.link);
    return { home, p };
  }
  fs.mkdirSync(path.dirname(p.copy), { recursive: true });
  fs.writeFileSync(p.copy, kind === 'current' ? SOURCE : '#!/bin/sh\necho old tw, no -u\n', { mode: 0o755 });
  fs.chmodSync(p.copy, 0o755);
  if (kind === 'current') fs.writeFileSync(p.reader, fs.readFileSync(path.join(systemRoot(), 'train/watch/schedule-line.mjs')), { mode: 0o644 });
  if (kind === 'current') fs.chmodSync(p.reader, 0o644);
  fs.symlinkSync(p.copy, p.link);
  return { home, p };
}

// protects: an update refreshes the tw this system linked, and never writes a person's own tw nor lays one where there was none
test("#1217 the 0.7.29 machine step refreshes a linked stale tw; a current, a person's own and an absent one stay as they are", () => {
  const entry = MIGRATIONS.find((e) => e.version === '0.7.29');
  assert.deepEqual(entry?.machine, ['tw-refresh']);
  assert.equal(typeof MACHINE['tw-refresh'], 'function');
  const step = (/** @type {string} */ home) => MACHINE['tw-refresh']({ home, deployment: null, env: {} });

  const stale = homeWith('stale');
  assert.match(refreshTw({ from: systemRoot(), home: stale.home, dry: true }), /tw\.sh: would be updated \(mode 755\)$/);
  assert.match(fs.readFileSync(stale.p.copy, 'utf8'), /old tw/, 'a dry run writes nothing');
  assert.equal(step(stale.home), `${stale.p.reader}: installed; ${stale.p.copy}: updated`);
  assert.ok(fs.readFileSync(stale.p.copy).equals(SOURCE));
  assert.equal(fs.statSync(stale.p.copy).mode & 0o777, 0o755);
  assert.equal(fs.readlinkSync(stale.p.link), stale.p.copy);
  assert.equal(step(stale.home), 'tw: current, nothing to refresh', 'repeatable');

  assert.equal(step(homeWith('current').home), 'tw: current, nothing to refresh');

  const foreign = homeWith('foreign');
  assert.equal(step(foreign.home), 'tw: foreign, nothing to refresh');
  assert.equal(fs.readFileSync(foreign.p.link, 'utf8'), 'my own\n');
  assert.ok(!fs.existsSync(foreign.p.copy));

  const none = homeWith('none');
  assert.equal(step(none.home), 'tw: not installed here, nothing to refresh');
  assert.ok(!fs.existsSync(none.p.copy) && !fs.lstatSync(none.p.link, { throwIfNoEntry: false }));
});
