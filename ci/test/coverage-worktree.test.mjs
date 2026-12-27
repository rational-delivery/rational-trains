import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { systemRoot } from '../../lib/system-root.mjs';
import { installRelease, pinned, putAll, unlayable } from './fixtures/laid-release.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ENTRY = path.join(here, '../coverage-worktree.sh');
const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1188-'));
  made.push(dir);
  return dir;
};
const git = (dir, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

const STAND_IN = `#!/usr/bin/env bash
{ echo "args=$*"; echo "head=$(git rev-parse HEAD)"; echo "branch=$(git symbolic-ref -q HEAD || echo detached)"; echo "top=$(git rev-parse --show-toplevel)"; echo "run_branch=\${RT_RUN_BRANCH-unset}"; echo "flag_base=\${RT_FLAG_BASE-unset}"; } > "$SEEN"
exit "\${STAND_IN_EXIT:-0}"
`;

function product() {
  const dir = path.join(tmp(), 'product');
  const rt = path.join(dir, 'rational-trains');
  fs.mkdirSync(path.join(rt, 'ci'), { recursive: true });
  fs.mkdirSync(path.join(rt, 'lib'), { recursive: true });
  fs.copyFileSync(ENTRY, path.join(rt, 'ci/coverage-worktree.sh'));
  fs.writeFileSync(path.join(rt, 'ci/cloud-test.sh'), STAND_IN, { mode: 0o755 });
  fs.writeFileSync(path.join(rt, 'lib/config.mjs'), "process.stdout.write('on\\n');\n");
  fs.writeFileSync(path.join(rt, 'lib/lay.mjs'), '');
  fs.mkdirSync(path.join(rt, 'train'), { recursive: true });
  fs.writeFileSync(path.join(rt, 'train/queue-crap.mjs'), 'process.exit(3);\n');
  fs.writeFileSync(path.join(dir, 'VERSION'), '0.1.0\n');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'one');
  git(dir, 'checkout', '-q', '-b', 'train/0.1.1');
  fs.writeFileSync(path.join(dir, 'VERSION'), '0.1.1\n');
  git(dir, 'commit', '-q', '-am', 'the train');
  const train = git(dir, 'rev-parse', 'HEAD');
  git(dir, 'checkout', '-q', 'main');
  fs.writeFileSync(path.join(dir, 'VERSION'), '0.1.0-local\n');
  git(dir, 'add', 'VERSION');
  fs.writeFileSync(path.join(dir, 'scratch.txt'), 'untracked\n');
  return { dir, train };
}

const state = (dir) => ({
  main: git(dir, 'rev-parse', 'refs/heads/main'),
  head: git(dir, 'symbolic-ref', 'HEAD'),
  branches: git(dir, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads'),
  index: git(dir, 'ls-files', '-s'),
  status: git(dir, 'status', '--porcelain'),
  files: ['VERSION', 'scratch.txt'].map((f) => fs.readFileSync(path.join(dir, f), 'utf8')),
  worktrees: git(dir, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')),
});

const run = (dir, ref, env = {}) => {
  const seen = path.join(path.dirname(dir), 'seen.txt');
  const outer = Object.fromEntries(Object.entries(process.env).filter(([name]) => !['RT_RUN_BRANCH', 'RT_FLAG_BASE'].includes(name)));
  const r = spawnSync('bash', ['rational-trains/ci/coverage-worktree.sh', ref], { cwd: dir, encoding: 'utf8', env: { ...outer, SEEN: seen, ...env } });
  return { ...r, seen: fs.existsSync(seen) ? Object.fromEntries(fs.readFileSync(seen, 'utf8').trim().split('\n').map((l) => l.split(/=(.*)/s).slice(0, 2))) : null };
};

// protects: #1188 the close-out's coverage runs at the train's commit, detached, and the primary checkout's main, index and files never move
test('#1188 coverage runs detached at the requested commit and leaves the primary checkout as it was', () => {
  const { dir, train } = product();
  const before = state(dir);
  const r = run(dir, 'train/0.1.1');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.seen.args, '--coverage');
  assert.equal(r.seen.head, train);
  assert.equal(r.seen.branch, 'detached');
  assert.notEqual(r.seen.top, fs.realpathSync(dir));
  assert.ok(!fs.existsSync(r.seen.top), 'the worktree it made is removed');
  assert.deepEqual(state(dir), before);
});

// protects: #1188 a failed coverage run keeps its exit and still leaves the primary checkout untouched
test("#1188 a failing coverage run's exit is the entry point's, and the primary checkout is unchanged", () => {
  const { dir, train } = product();
  const before = state(dir);
  const r = run(dir, 'train/0.1.1', { STAND_IN_EXIT: '7' });
  assert.equal(r.status, 7);
  assert.equal(r.seen.head, train);
  assert.equal(r.seen.branch, 'detached');
  assert.ok(!fs.existsSync(r.seen.top));
  assert.deepEqual(state(dir), before);
});

// protects: #1188 the origin's train branch wins over none locally, after a fetch, with no local branch made
test("#1188 a ref only the origin holds resolves to origin's commit, and no branch is created", () => {
  const { dir, train } = product();
  const origin = path.join(path.dirname(dir), 'origin.git');
  git(dir, 'clone', '-q', '--bare', dir, origin);
  git(dir, 'remote', 'add', 'origin', origin);
  git(dir, 'branch', '-q', '-D', 'train/0.1.1');
  const before = state(dir);
  const r = run(dir, 'train/0.1.1');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.seen.head, train);
  assert.equal(r.seen.branch, 'detached');
  assert.deepEqual(state(dir), before);
});

// protects: a train's coverage read on main's release, or a build started on a tree that holds none (process)
test("[2752-af77f7] the coverage worktree runs the release its commit pins, and none where that cannot be laid", () => {
  const files = { 'ci/cloud-test.sh': `${STAND_IN.replace('{ echo "args', '{ echo "release=$(cat rational-trains/VERSION)"; echo "args')}`, 'lib/config.mjs': "process.stdout.write('on\\n');\n", 'train/queue-crap.mjs': 'process.exit(3);\n' };
  const [old, next] = ['0.9.0', '0.9.1'].map((v) => installRelease(os.homedir(), v, files));
  const dir = path.join(tmp(), 'product');
  const at = (branch, pin) => {
    putAll(dir, pinned(pin));
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', branch);
    git(dir, 'branch', '-q', '-f', branch);
  };
  fs.mkdirSync(dir);
  git(dir, 'init', '-q', '-b', 'work');
  for (const [branch, pin] of [['main', old], ['train/0.1.1', next], ['train/0.1.2', unlayable('0.9.7')]]) at(branch, pin);
  putAll(dir, { 'rational-trains/ci/coverage-worktree.sh': fs.readFileSync(ENTRY, 'utf8'), 'rational-trains/lib/lay.mjs': `import { spawnSync } from 'node:child_process';\nprocess.exitCode = spawnSync(process.execPath, [${JSON.stringify(path.join(systemRoot(), 'lib/lay.mjs'))}, ...process.argv.slice(2)], { stdio: 'inherit' }).status ?? 1;\n` });

  for (const [ref, version] of [['main', '0.9.0'], ['train/0.1.1', '0.9.1']]) {
    const r = run(dir, ref);
    assert.deepEqual([r.status, r.seen?.release], [0, version], r.stderr);
  }
  fs.rmSync(path.join(path.dirname(dir), 'seen.txt'));
  const refused = run(dir, 'train/0.1.2');
  assert.deepEqual([refused.status, refused.seen], [1, null]);
  assert.match(refused.stderr, /^lay: release 0\.9\.7 is not installed on this machine/m);
  assert.equal(git(dir, 'worktree', 'list').split('\n').length, 1);
});

// protects: #1217 a train ref's detached run is recorded as the train's branch against main; any other ref's keeps its own
test('#1217 a train ref hands cloud-test.sh its branch and main as the base; main and a commit hand neither', () => {
  const { dir, train } = product();
  for (const ref of ['train/0.1.1', 'origin/train/0.1.1']) {
    if (ref.startsWith('origin/')) git(dir, 'update-ref', 'refs/remotes/origin/train/0.1.1', train);
    const r = run(dir, ref);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual([r.seen.branch, r.seen.run_branch, r.seen.flag_base], ['detached', 'train/0.1.1', 'origin/main'], ref);
  }
  for (const ref of ['main', train]) {
    const r = run(dir, ref);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual([r.seen.run_branch, r.seen.flag_base], ['unset', 'unset'], ref);
  }
});

// protects: #1188 an unknown ref stops before any worktree or run
test('#1188 a ref that names no commit stops with no run and no worktree', () => {
  const { dir } = product();
  const before = state(dir);
  const r = run(dir, 'train/9.9.9');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /train\/9\.9\.9 names no commit/);
  assert.equal(r.seen, null);
  assert.deepEqual(state(dir), before);
});

// protects: #1188 both close-out templates' step 0b invoke the entry point, never a checkout
test("#1188 step 0b of the close-out templates runs coverage-worktree.sh and checks out nothing", () => {
  for (const rel of ['train/setup/templates/train-close-out.md', '.github/ISSUE_TEMPLATE/train-close-out.md']) {
    const text = fs.readFileSync(path.join(here, '../..', rel), 'utf8');
    const step = text.slice(text.indexOf('**0b. Coverage'), text.indexOf('**0c.'));
    assert.match(step, /rational-trains\/ci\/coverage-worktree\.sh train\/<version>/, rel);
    assert.doesNotMatch(step, /checkout|cloud-test\.sh/, rel);
  }
});
