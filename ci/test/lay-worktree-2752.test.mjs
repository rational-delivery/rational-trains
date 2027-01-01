// @ts-check
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { counted } from '../../lib/laid.mjs';
import { layWorktree, moveLaid } from '../../lib/lay-worktree.mjs';
import { tryHold } from '../../lib/lock.mjs';
import { loadSettings, REGISTRY, useRegistry } from '../../lib/settings.mjs';
import { COPY_FILE, SYSTEM_FOLDER, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { runNight } from '../../lib/test-executor/schedule.mjs';
import { runner } from '../../lib/command-result.mjs';
import { install } from '../../train/dispatch-cron.mjs';
import { main as laneMain } from '../../train/lane-exec.mjs';
import { readAtMain } from '../../train/make-up-main.mjs';
import { backToEntry, leaveAsFound } from '../../train/queue-back.mjs';
import { readMergedSettings } from '../../train/queue-bring-in.mjs';
import { checkMarks, trialPlace, trialWorktree } from '../../train/update-trial.mjs';
import { installRelease, pinned, putAll, releaseIn, unlayable } from './fixtures/laid-release.mjs';

/** @typedef {import('./fixtures/laid-release.mjs').Files} Files */

const HOME = os.homedir();
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lay-worktree-2752-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

/** @param {string} cwd @param {string[]} args */
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** The settings check of a release says which release it is. @param {string} version */
const release = (version) => installRelease(HOME, version, { 'train/deployment.mjs': `console.log('  ❌ release ${version}');\nprocess.exitCode = 1;\n` });
const [OLD, NEW] = ['0.9.0', '0.9.1'].map(release);
/** The committed copy an installation has before its first pin. @type {Files} */
const COPY = { [COPY_FILE]: 'source x\n', [`${SYSTEM_FOLDER}/VERSION`]: '0.8.9\n', [`${SYSTEM_FOLDER}/lib/system-root.mjs`]: 'export {};\n', [`${SYSTEM_FOLDER}/train/deployment.mjs`]: "console.log('  ❌ release 0.8.9');\nprocess.exitCode = 1;\n" };
// Where the system is the repository's root, the commands of the schedule are read there.
const DISPATCH = systemPrefix() === '' ? { 'train/dispatch.sh': '#!/bin/sh\n' } : {};

/** `files` as the one commit on top. @param {string} root @param {Files} files */
function commit(root, files) {
  const kept = git(root, 'ls-files').split('\n').filter(Boolean);
  if (kept.length) git(root, 'rm', '-qr', '--cached', '.');
  for (const rel of kept) fs.rmSync(path.join(root, rel), { force: true });
  putAll(root, files);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'x');
  return git(root, 'rev-parse', 'HEAD');
}

/** A checkout of a product, `main` and `train` its branches' files, both on its origin. @param {Files} main @param {Files} [train] */
function product(main, train = main) {
  const top = fs.mkdtempSync(path.join(dir, 'product-'));
  const [origin, repo] = ['origin.git', 'repo'].map((n) => path.join(top, n));
  git(top, 'init', '-q', '--bare', '-b', 'main', origin);
  git(top, 'init', '-q', '-b', 'main', repo);
  git(repo, 'remote', 'add', 'origin', origin);
  commit(repo, { 'README.md': 'x\n', ...DISPATCH, ...main });
  git(repo, 'push', '-q', 'origin', 'main');
  git(repo, 'checkout', '-q', '-b', 'train/0.9.5');
  commit(repo, { 'README.md': 'the train\n', ...DISPATCH, ...train });
  git(repo, 'push', '-q', 'origin', 'train/0.9.5');
  git(repo, 'checkout', '-q', 'main');
  git(repo, 'fetch', '-q', 'origin');
  return { top, origin, repo };
}
const worktrees = (/** @type {string} */ repo) => git(repo, 'worktree', 'list').split('\n').length;

/** @param {ReturnType<typeof product>} p @param {{ controlled?: boolean }} [o] controlled: the commit is one the activation controller runs from, which a pin's always is (#2762) */
function installing({ top, repo }, { controlled = false } = {}) {
  const wt = path.join(top, 'rt-dispatcher');
  const world = { wt, crontab: '# mine\n5 * * * * true\n', /** @type {(string | null)[]} */ activated: [] };
  const c = { repo, worktree: wt, newWorktree: wt, home: HOME, env: process.env, stateDir: path.join(top, 'state'), crontab: 'stub-crontab', deployment: null, cronLog: path.join(top, 'logs/cron.log'), log: path.join(top, 'd.log') };
  /** @type {import('../../train/dispatch-cron.mjs').Run} */
  const run = (cmd, args, o) => {
    if (controlled && args.includes('cat-file')) return { status: 0, stdout: '', stderr: '' };
    if (cmd !== c.crontab) return runner(cmd, args, o);
    if (args[0] === '-') world.crontab = String(o?.input);
    return { status: 0, stdout: world.crontab, stderr: '' };
  };
  const activate = () => (world.activated.push(releaseIn(wt)), { state: 'current', lines: [], version: null });
  return { world, install: () => install(c, run, { activate, processOnly: [] }) };
}

// protects: a schedule whose worktree holds no dispatcher, or one written, or a worktree left, after its release could not be laid (integration)
test("[2752-31a32c] --install's worktree holds the pinned release, and a failed lay removes it and leaves the crontab byte for byte", { skip: os.platform() !== 'linux' && 'linux crontab path' }, () => {
  for (const controlled of [false, true]) {
    const good = installing(product(pinned(OLD)), { controlled });
    good.install();
    assert.equal(releaseIn(good.world.wt), '0.9.0');
    assert.deepEqual(good.world.activated, ['0.9.0'], 'laid before the activation reads it');
    assert.match(good.world.crontab, /^# mine\n5 \* \* \* \* true\n.*rt-dispatcher\/.*dispatch\.sh --tick/);

    const p = product(pinned(unlayable('0.9.7')));
    const bad = installing(p, { controlled });
    const before = bad.world.crontab;
    assert.throws(bad.install, (/** @type {Error} */ e) => /release 0\.9\.7 is not laid in \S+rt-dispatcher \(rt lay --root \S+rt-dispatcher lays it\): /.test(e.message) && e.message.endsWith(`== nothing installed, and ${bad.world.wt} removed again: the schedule is as it was`));
    assert.deepEqual([bad.world.crontab, fs.existsSync(bad.world.wt), worktrees(p.repo), bad.world.activated], [before, false, 1, []]);
  }
});

/** The driver up to its install step, which sees the tree its worktree step left. @param {ReturnType<typeof product>} p */
async function lane({ top, repo }) {
  const worktree = path.join(top, 'wt');
  /** @type {(string | null)[]} */
  const seen = [];
  const steps = { install: () => { seen.push(releaseIn(worktree)); throw new Error('stopped here'); } };
  const argv = ['--car', '2', '--train', '1', '--base', 'origin/train/0.9.5', '--executor', 'command', '--command', path.join(top, 'x.mjs'), '--worktree', worktree, '--execution', 'command:t', '--verifier-model', 'claude-opus-5-5'];
  /** @type {string[]} */
  const said = [];
  await laneMain(argv, /** @type {any} */ ({ env: process.env, repo, steps, issue: () => ({ title: 'A car', body: 'x', text: 'x', labels: [] }), out: (/** @type {string} */ s) => said.push(s), write: async () => ({ ok: true }), rates: {} }));
  return { worktree, seen, block: JSON.parse(said.join('')).block };
}

// protects: a car developed and tested on main's release, or on a kept worktree's edited one (integration)
test("[2752-21b742] a lane's worktree has the train's pin laid while main names another release, a kept one again", async () => {
  const p = product(pinned(OLD), pinned(NEW));
  const { worktree, seen } = await lane(p);
  assert.deepEqual([seen, git(worktree, 'status', '--porcelain')], [['0.9.1'], '']);
  putAll(worktree, { [`${SYSTEM_FOLDER}/VERSION`]: 'mine\n', 'work.txt': 'uncommitted\n' });
  assert.deepEqual((await lane(p)).seen, ['0.9.1']);

  commit(worktree, pinned(unlayable('0.9.7')));
  putAll(worktree, { 'work.txt': 'uncommitted\n' });
  const kept = await lane(p);
  assert.match(kept.block, /^the worktree was not made: release 0\.9\.7 is not laid in /);
  assert.deepEqual([kept.seen, releaseIn(worktree), fs.readFileSync(path.join(worktree, 'work.txt'), 'utf8')], [[], '0.9.1', 'uncommitted\n'], 'a kept worktree is left as it is');
});

/** The night's train and main runs: git real, every other command `status`, and the release its folder had. @param {ReturnType<typeof product>} p @param {(what: string) => number} [statusOf] */
function night({ repo }, statusOf = () => 0) {
  /** @type {{ what: string, release: string | null }[]} */
  const ran = [];
  /** @type {string[]} */
  const said = [];
  const exec = (/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {{ cwd?: string }} */ o = {}) => {
    if (cmd === 'git') return runner(cmd, args);
    const what = path.basename(args[0]);
    if (o.cwd && o.cwd !== repo) ran.push({ what, release: releaseIn(o.cwd) });
    return { status: statusOf(what), stdout: what === 'product.mjs' ? 'none\n' : '' };
  };
  const env = { ...process.env, RT_GCP_PROJECT: 'none' };
  const status = runNight('train', /** @type {any} */ ({ settings: loadSettings({ env }), env, root: repo, exec, say: (/** @type {string} */ l) => said.push(l) }));
  return { status, ran, said: said.join('\n'), left: worktrees(repo) };
}

/** What the grooming's reading of `head` finds in its tree when it first reads it. @param {ReturnType<typeof product>} p @param {string} head */
async function readingOf({ repo }, head) {
  /** @type {(string | null)[]} */
  const seen = [];
  await assert.rejects(readAtMain({ head, files: [] }, { root: repo, load: ({ repoRoot }) => { seen.push(releaseIn(repoRoot)); throw new Error('stopped here'); } }), /stopped here|not laid/);
  return seen;
}

/** @param {ReturnType<typeof product>} p */
const trialOf = ({ repo }) => trialPlace({ repo, version: '0.9.9' });

// protects: a night, a make-up or an update judged with no release, or with another commit's (integration)
test('[2752-af77f7] the night, the reading of main and the trial each run with the release their commit pins', async () => {
  const p = product(pinned(OLD), pinned(NEW));
  const ran = night(p);
  assert.deepEqual([ran.status, ran.ran, ran.left], [0, ['product.mjs', 'cloud-test.sh'].map((what) => ({ what, release: '0.9.1' })), 1], ran.said);
  for (const [ref, version] of [['origin/main', '0.9.0'], ['origin/train/0.9.5', '0.9.1']]) assert.deepEqual(await readingOf(p, git(p.repo, 'rev-parse', ref)), [version]);
  const { worktree } = trialWorktree({ repo: p.repo, version: '0.9.9' });
  assert.deepEqual([...(checkMarks(worktree) ?? [])], [['release 0.9.0', '']], "the base check is the tree's own tool");
});

// protects: a tree whose release could not be laid run all the same, or left behind (integration)
test('a failed lay ends the night red with nothing run, the reading of main, and the trial with its worktree and branch gone', async () => {
  const p = product(pinned(unlayable('0.9.7')));
  const ran = night(p);
  assert.deepEqual([ran.status, ran.ran, ran.left], [1, [], 1]);
  assert.match(ran.said, /^!! release 0\.9\.7 is not laid in .*: nothing ran$/m);
  assert.deepEqual([await readingOf(p, git(p.repo, 'rev-parse', 'HEAD')), worktrees(p.repo)], [[], 1]);
  assert.throws(() => trialWorktree({ repo: p.repo, version: '0.9.9' }), /release 0\.9\.7 is not laid in /);
  assert.deepEqual([fs.existsSync(trialOf(p).worktree), worktrees(p.repo), git(p.repo, 'branch', '--list', trialOf(p).branch)], [false, 1, '']);
});

// protects: an install command that could not be read passing for a product with none (integration)
test('a night whose tree cannot say its install command is red, and tests nothing', () => {
  const ran = night(product(pinned(OLD)), (what) => (what === 'product.mjs' ? 1 : 0));
  assert.deepEqual([ran.status, ran.ran.map((r) => r.what)], [1, ['product.mjs']]);
  assert.match(ran.said, /^!! the install command of origin\/train\/0\.9\.5 was not read \(lib\/product\.mjs, exit 1\): nothing ran$/m);
});

// protects: a queue that goes on after its merge with the settings of the release the car came with (integration)
test("[2752-608d54] a bring-in that moves the pin lays the merged tree's release, then reads its settings", async (t) => {
  t.after(() => useRegistry(REGISTRY));
  const lib = Object.fromEntries(fs.readdirSync(path.join(systemRoot(), 'lib'), { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(systemRoot(), path.join(e.parentPath, e.name))).map((rel) => [rel, fs.readFileSync(path.join(systemRoot(), rel), 'utf8')]));
  const renamed = lib['lib/settings.mjs'].replace("key: 'releaseFetch', variable: 'RT_RELEASE_FETCH'", "key: 'queueNew', variable: 'RT_QUEUE_NEW'");
  assert.notEqual(renamed, lib['lib/settings.mjs']);
  const merged = installRelease(HOME, '0.9.2', { ...lib, 'lib/settings.mjs': renamed, 'settings.defaults.conf': 'RT_QUEUE_NEW=on\n' });
  const { repo } = product(pinned(OLD), pinned(merged));
  layWorktree(repo);
  const from = git(repo, 'rev-parse', 'HEAD');
  const read = () => readMergedSettings({ sh: (cmd, args) => execFileSync(cmd, args, { cwd: repo, encoding: 'utf8' }), from, repoRoot: repo });
  assert.deepEqual([await read(), releaseIn(repo)], [false, '0.9.0']);
  git(repo, 'merge', '-q', '--no-edit', 'origin/train/0.9.5');
  assert.deepEqual([await read(), releaseIn(repo)], [true, '0.9.2']);
  const systemFile = path.join(repo, SYSTEM_FOLDER, 'settings.defaults.conf');
  assert.equal(loadSettings({ env: {}, root: null, localDir: null, repoRoot: repo, systemFile }).get('queueNew'), 'on');
});

/** Every entry under `at` with its time and size. @param {string} at */
const tree = (at) => /** @type {string[]} */ (fs.readdirSync(at, { recursive: true })).filter((rel) => !rel.startsWith('.git')).sort().map((rel) => [rel, fs.statSync(path.join(at, rel)).mtimeMs, fs.statSync(path.join(at, rel)).size].join(' '));

// protects: a product with a committed copy, or the system's own repository, that a cut writes into or stops at (integration)
test("[2752-5359e7] in the system's own tree and in a committed copy no place lays or writes anything", { skip: os.platform() !== 'linux' && 'linux crontab path' }, async () => {
  const own = { VERSION: '0.9.9\n', 'lib/system-root.mjs': 'export {};\n', 'lib/product.mjs': '' };
  for (const [files, version] of /** @type {[Files, string | null][]} */ ([[COPY, '0.8.9'], [own, null]])) {
    const p = product(files);
    const clean = (/** @type {string} */ at) => assert.equal(git(at, 'status', '--porcelain', '--ignored'), '', at);
    const before = tree(p.repo);
    assert.equal(layWorktree(p.repo), null);
    const r = spawnSync(process.execPath, [path.join(systemRoot(), 'lib/lay.mjs'), '--root', p.repo], { encoding: 'utf8' });
    assert.deepEqual([r.status, tree(p.repo)], [0, before], 'the command the coverage build runs');
    for (const controlled of [false, true]) {
      const { world, install: made } = installing(p, { controlled });
      made();
      clean(world.wt);
      git(p.repo, 'worktree', 'unlock', world.wt);
      git(p.repo, 'worktree', 'remove', world.wt);
    }
    const { seen, worktree } = await lane(p);
    assert.deepEqual(seen, [version]);
    clean(worktree);
    assert.deepEqual(night(p).ran.map((x) => x.release), [version, version]);
    assert.deepEqual(await readingOf(p, git(p.repo, 'rev-parse', 'HEAD')), [version]);
    clean(trialWorktree({ repo: p.repo, version: '0.9.9' }).worktree);
    clean(p.repo);
  }
});

/** @param {ReturnType<typeof product>} p @param {string} ref */
function worktreeAt({ top, repo }, ref) {
  const wt = path.join(top, 'moved');
  git(repo, 'worktree', 'add', '-q', '--detach', wt, ref);
  layWorktree(wt);
  const inWt = (/** @type {string[]} */ args) => runner('git', ['-C', wt, ...args]);
  return { wt, inWt, state: () => [git(wt, 'rev-parse', 'HEAD'), releaseIn(wt), git(wt, 'status', '--porcelain')] };
}

// protects: a worktree left with no factory, or half of two, by a move whose release cannot be laid (integration)
test('a move whose lay fails ends at the commit and the release it began with, from a copy and from a pin', () => {
  for (const [files, version] of /** @type {[Files, string][]} */ ([[COPY, '0.8.9'], [pinned(OLD), '0.9.0']])) {
    const p = product(files, pinned(unlayable('0.9.7')));
    const { wt, inWt, state } = worktreeAt(p, 'origin/main');
    const before = state();
    assert.equal(before[1], version);
    assert.throws(() => moveLaid(wt, 'origin/train/0.9.5', inWt), /did not move to origin\/train\/0\.9\.5 \(release 0\.9\.7 is not laid in /);
    assert.deepEqual(state(), before);
  }
});

// protects: a checkout that moves under a lay that writes, or a way back begun, and waited for, where nothing had moved (integration)
test('a move that is not given the lay lock changes nothing and says who holds it, from a copy and from a pin', () => {
  for (const files of [COPY, pinned(OLD)]) {
    const { wt, inWt, state } = worktreeAt(product(files, pinned(NEW)), 'origin/main');
    // Half laid, as a folder whose lay holds the lock is.
    if (files !== COPY) fs.rmSync(path.join(wt, SYSTEM_FOLDER, 'train/deployment.mjs'));
    const before = state();
    /** @type {string[][]} */
    const asked = [];
    const held = tryHold(path.join(git(wt, 'rev-parse', '--absolute-git-dir'), 'rt-lay.lock'));
    assert.ok(held != null);
    try {
      assert.throws(() => moveLaid(wt, 'origin/train/0.9.5', (args) => (asked.push(args), inWt(args)), { waitMs: 0 }), /did not move to origin\/train\/0\.9\.5 \(another process lays .*\/rational-trains \(its lock is .*rt-lay\.lock\): run this again once it ends\)$/);
    } finally {
      fs.closeSync(held);
    }
    assert.deepEqual([state(), asked.filter(([verb]) => verb === 'checkout')], [before, []]);
    moveLaid(wt, 'origin/train/0.9.5', inWt, { waitMs: 0 });
    assert.equal(state()[1], '0.9.1');
  }
});

// protects: a release laid whole under a commit the move then went back from (integration)
test('a move that fails once the new release is laid has the old one laid again', () => {
  const { wt, inWt, state } = worktreeAt(product(pinned(OLD), pinned(NEW)), 'origin/main');
  const before = state();
  const log = (/** @type {string} */ line) => { if (line.includes('0.9.1')) throw new Error('stopped here'); };
  assert.throws(() => moveLaid(wt, 'origin/train/0.9.5', inWt, { log }), /did not move to .*stopped here/);
  assert.deepEqual(state(), before);
});

// protects: a queue that stops after its merge and leaves the target's release under the car's own commit (integration)
test("the queue's way back, after a failure and after a dry run, puts the car's own release back too", () => {
  for (const [files, version] of /** @type {[Files, string][]} */ ([[COPY, '0.8.9'], [pinned(OLD), '0.9.0']])) {
    for (const dryRun of [false, true]) {
      const { repo } = product(files, pinned(NEW));
      layWorktree(repo);
      const state = () => [git(repo, 'rev-parse', 'HEAD'), releaseIn(repo), git(repo, 'status', '--porcelain')];
      const [carHead, ...rest] = state();
      assert.deepEqual(rest, [version, '']);
      git(repo, 'merge', '-q', '--no-edit', 'origin/train/0.9.5');
      layWorktree(repo);
      assert.equal(releaseIn(repo), '0.9.1');
      /** @type {string[]} */
      const said = [];
      const o = { sh: (/** @type {string} */ cmd, /** @type {string[]} */ args) => execFileSync(cmd, args, { cwd: repo, encoding: 'utf8' }), log: (/** @type {string} */ l) => said.push(l), root: repo };
      if (dryRun) leaveAsFound({ ...o, carHead, release: { list: ['README.md'] } });
      else backToEntry({ ...o, run: { carHead, made: git(repo, 'rev-parse', 'HEAD') } });
      assert.match(said.join('\n'), /^== .*the branch is back at /);
      assert.deepEqual(state(), [carHead, version, '']);
    }
  }
});

// protects: a move between two pins that empties the folder its own process runs from, and the packages installed in it (integration)
test('a move from one pin to another replaces the files that differ and keeps the packages installed in the folder', () => {
  const p = product(pinned(OLD), pinned(NEW));
  const { wt, inWt, state } = worktreeAt(p, 'origin/main');
  const installed = `${SYSTEM_FOLDER}/node_modules/pkg/index.js`;
  putAll(wt, { [installed]: 'x\n' });
  moveLaid(wt, 'origin/train/0.9.5', inWt);
  assert.deepEqual(state(), [git(p.repo, 'rev-parse', 'origin/train/0.9.5'), '0.9.1', '']);
  assert.ok(fs.existsSync(path.join(wt, installed)));
});

const CUT = /'worktree', '?add\b|\bgit(?: -C \S+)? worktree add|checkout-index|git clone|\['clone'/g;
/** The files that lay what they cut, and how many trees each cuts. */
const LAYS = { 'ci/coverage-worktree.sh': 1, 'train/conductor-worktree.mjs': 1, 'lib/test-executor/schedule.mjs': 1, 'train/dispatch-cron.mjs': 2, 'train/lane-exec.mjs': 1, 'train/locked-tests.mjs': 1, 'train/make-up-main.mjs': 1, 'train/update-trial.mjs': 1 };
/** @type {Record<string, string>} every file that cuts a tree and does not lay it, with why */
const EXEMPT = {
  'ci/coverage-daily-build.json': 'the cloud build lays its own release (#2757)',
  'ci/nightly-train-build.json': 'the cloud build lays its own release (#2757)',
  'ci/macos-check.mjs': "the system's own repository, and scratch origins",
  'cloud-reviewer/entrypoint.sh': 'a review only reads the tree',
  'cloud-reviewer/lib/pr-checkout.mjs': 'a review only reads the tree',
  'cloud-reviewer/lib/train-run.mjs': 'a review only reads the tree',
  'lib/reinstall.mjs': 'a command for a person',
  'prompts/conductor/start.txt': 'a session cuts it by hand (#2760)',
  'prompts/lane/brief.txt': 'a session cuts it by hand (#2760)',
  'quality/bench/arm-b.mjs': 'a bench arm holds its own system',
  'quality/replay-selection.mjs': 'the first product alone, at its old commits',
  'train/activate.mjs': 'the activation lays its candidate itself (#2762)',
  'train/pin-ready.mjs': 'the check only reads the tree (#2826)',
  'train/setup/rehearsal-repos.mjs': "clones of the candidate's own repository",
  'train/setup/rehearsal.mjs': 'a scratch product before its installation',
  'train/uninstall.mjs': 'a command for a person',
};

/** The shipped files that are run or sent to a model. @param {string} at @returns {string[]} */
const shipped = (at = '') =>
  fs.readdirSync(path.join(systemRoot(), at), { withFileTypes: true }).flatMap((e) => {
    const rel = path.posix.join(at, e.name);
    if (e.isDirectory()) return ['.git', '.claude', 'node_modules', 'test', 'docs', 'changelog.d'].includes(e.name) ? [] : shipped(rel);
    return e.isFile() && (!e.name.includes('.') || /\.(?:[cm]?js|sh|json|ya?ml|txt|conf)$/.test(e.name)) && counted(`${SYSTEM_FOLDER}/${rel}`) ? [rel] : [];
  });

// protects: a tenth tool that cuts a worktree and runs its missing factory (unit)
test('[2752-311e06] every worktree add, checkout-index and git clone in shipped code lays its release or is named as exempt', () => {
  const cuts = shipped().flatMap((rel) => {
    const code = fs.readFileSync(path.join(systemRoot(), rel), 'utf8').split('\n').filter((l) => !/^\s*(?:\/\/|\*|\/\*|#)/.test(l)).join('\n');
    const n = [...code.matchAll(CUT)].length;
    return n ? [{ rel, n, lays: [...code.matchAll(/(?<!function )\blay(?:Worktree|Cut)\(|lib\/lay\.mjs"/g)].length }] : [];
  });
  const laying = cuts.filter((c) => !(c.rel in EXEMPT));
  assert.deepEqual(laying.filter((c) => c.lays < c.n), [], 'a cut with no lay: call layWorktree on its tree, or name the file in EXEMPT with why');
  assert.deepEqual(Object.fromEntries(laying.map((c) => [c.rel, c.n]).sort()), LAYS, 'a new cut: lay it, then count it in LAYS');
  assert.deepEqual(Object.keys(EXEMPT).filter((rel) => !cuts.some((c) => c.rel === rel)), [], 'an exempt file that cuts nothing');
});
