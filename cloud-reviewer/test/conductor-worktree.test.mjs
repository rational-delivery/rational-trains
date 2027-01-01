// Imported first: the made-up names, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { conductorPlace, conductorsVerdict, trusts } from '../../train/conductor-worktree.mjs';
import { conductorsDir, OWN_STATE, stateDir } from '../../lib/files.mjs';
import { loadSettings } from '../../lib/settings.mjs';
import { runner } from '../../lib/command-result.mjs';
import { FIRST_RUN } from '../../train/conductor-start.mjs';
import { config, filesOf, tick } from '../../train/dispatch.mjs';
import { reap } from '../../train/worktree-reaper.mjs';
import { installRelease, pinned, putAll, releaseIn, unlayable } from '../../ci/test/fixtures/laid-release.mjs';
import { COMMENTED, issueSaid } from '../../ci/test/fixtures/issue-gh.mjs';

const NOW = new Date('2026-11-05T09:00:00Z');
const GREEN = "#708 🟢 green: Cart 0.7.16 may start (the owner's go and all six conditions hold)\n";
const NO_REPO = { head: () => 'c0ffee00'.padEnd(40, '0'), files: () => [], resolve: () => null, version: () => null };
const ok = (stdout = '') => ({ status: 0, stdout, stderr: '', error: null });

/** Its own origin, primary checkout and home in a temp folder; tmux, gh, the signal and claude stood in, git real. @param {{ trust?: 'conductors' | 'primary' | null, local?: boolean, env?: Record<string, string> }} [o] */
function world({ trust = 'conductors', local = true, env = {} } = {}) {
  const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'conductor-432-')));
  const [origin, primary, other, home] = ['origin.git', 'solution/primary', 'other', 'home'].map((p) => path.join(top, p));
  const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...args) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  for (const dir of [primary, home]) fs.mkdirSync(dir, { recursive: true });
  git(top, 'init', '-q', '--bare', '-b', 'main', origin);
  git(primary, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(primary, 'VERSION'), '0.7.16\n');
  fs.writeFileSync(path.join(primary, 'CLAUDE.md'), 'the rules of main\n');
  git(primary, 'add', '-A');
  git(primary, 'commit', '-qm', 'base');
  git(primary, 'remote', 'add', 'origin', origin);
  git(primary, 'push', '-q', 'origin', 'main');
  fs.writeFileSync(path.join(primary, 'rational-trains.env'), 'RT_REPO_NAME=from-the-primary\n');
  if (local) {
    fs.mkdirSync(path.join(primary, '.claude'));
    fs.writeFileSync(path.join(primary, '.claude', 'settings.local.json'), '{"permissions":{"allow":["Bash(git status)"]}}\n');
  }
  const w = {
    top, origin, primary, home, git, state: 'ready', sessions: new Set(), /** @type {string[][]} */ calls: [], /** @type {string[]} */ comments: [],
    c: config({ HOME: home, DISPATCH_CHECKOUT: primary, DISPATCH_SIGNAL: 'SIGNAL', DISPATCH_GH: 'GH', DISPATCH_TMUX: 'TMUX', DISPATCH_GATE: 'GATE', DISPATCH_PS: 'PS', DISPATCH_CLAUDE: '/fake/claude', DISPATCH_CRONTAB: 'CRONTAB', DISPATCH_START_CHECK_MS: '0', ...env }),
    /** @param {string} cmd @param {string[]} args @param {{ input?: string, timeout?: number }} [opts] */
    run: (cmd, args, opts = {}) => {
      w.calls.push([cmd, ...args]);
      if (cmd === 'git') return runner(cmd, args, opts);
      if (cmd === 'SIGNAL' && args[0] === '--set-state') return ((w.state = args[2]), ok());
      if (cmd === 'SIGNAL' && args[0] === '--weekly-window') return ok('default\n');
      if (cmd === 'SIGNAL') return ok(w.state === 'ready' ? GREEN : '');
      if (cmd === 'GH' && args[1] === 'view') return ok(issueSaid(`**Short name:** T\n**State:** ${w.state}\n`));
      if (cmd === 'GH' && args[1] === 'comment') return (w.comments.push(String(opts.input)), ok(COMMENTED));
      if (cmd === 'GATE') return ok('GATE: GO\n');
      if (cmd === 'TMUX' && args[2] === 'has-session') return { ...ok(), status: w.sessions.has(args[4].replace(/^=/, '')) ? 0 : 1 };
      if (cmd === 'TMUX' && args[2] === 'list-sessions') return w.sessions.size ? ok([...w.sessions].join('\n')) : { ...ok(), status: 1, stderr: 'no server running' };
      if (cmd === 'TMUX' && args[2] === 'new-session') return (w.sessions.add(args[args.indexOf('-s') + 1]), ok());
      throw new Error(`unexpected call: ${cmd} ${args.join(' ')}`);
    },
    tick: () => tick({ c: w.c, run: w.run, notify: () => true, sleep: () => {}, now: NOW, repo: () => NO_REPO }),
    get folder() {
      return conductorsDir(home, w.c.deployment);
    },
    get dir() {
      return path.join(w.folder, '708');
    },
    /** @param {string} p */
    shown: (p) => `~/${path.relative(home, p)}`,
    started: () => w.calls.filter((x) => x[3] === 'new-session').at(-1) ?? null,
    /** One more commit on origin/main, from another clone, so the primary's origin/main is behind until a fetch. */
    advance: () => {
      if (!fs.existsSync(other)) git(top, 'clone', '-q', origin, other);
      fs.appendFileSync(path.join(other, 'CLAUDE.md'), 'a later rule\n');
      git(other, 'commit', '-qam', 'later');
      git(other, 'push', '-q', 'origin', 'main');
      return git(other, 'rev-parse', '--short', 'HEAD');
    },
    /** origin/main holding `files` alone, beside its CLAUDE.md. @param {Record<string, string>} files */
    release: (files) => {
      if (!fs.existsSync(other)) git(top, 'clone', '-q', origin, other);
      git(other, 'rm', '-qr', '.');
      putAll(other, { 'CLAUDE.md': 'the rules of main\n', ...files });
      git(other, 'add', '-A');
      git(other, 'commit', '-qm', 'a release');
      git(other, 'push', '-q', 'origin', 'main');
      return git(other, 'rev-parse', 'HEAD');
    },
    /** As a train that ran, stopped and was set back to ready: no session, no lock. */
    again: () => {
      w.state = 'ready';
      w.sessions.clear();
      fs.rmSync(filesOf(w.c).lock, { force: true });
      w.calls.length = 0;
    },
    done: () => fs.rmSync(top, { recursive: true, force: true }),
  };
  const trusted = trust === 'conductors' ? w.folder : trust === 'primary' ? primary : null;
  if (trusted) fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ projects: { [primary]: { hasTrustDialogAccepted: true }, [trusted]: { hasTrustDialogAccepted: true } } }));
  return w;
}

const flagOf = (/** @type {string[]} */ args, /** @type {string} */ flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : null);

// protects: a conductor that loads a stale primary's CLAUDE.md, or loses the primary's local permissions in its worktree
test('#432 a start makes the conductor its own worktree on origin/main, starts it there with the primary\'s local settings, and names the commit', () => {
  const w = world();
  try {
    const line = w.tick();
    const head = w.git(w.primary, 'rev-parse', '--short', 'origin/main');
    assert.match(line, new RegExp(`STARTED #708 on 🟢: .*; its conductor in ${w.shown(w.dir)} at origin/main ${head}$`));
    assert.ok(!line.includes(w.home), 'the tick line, which the snapshot uploads, names no home path');
    assert.equal(w.git(w.dir, 'rev-parse', '--short', 'HEAD'), head);
    assert.equal(runner('git', ['-C', w.dir, 'symbolic-ref', '-q', 'HEAD']).status, 1, 'detached');
    const args = /** @type {string[]} */ (w.started());
    assert.equal(flagOf(args, '-c'), w.dir);
    assert.equal(flagOf(args, '--settings'), path.join(w.primary, '.claude', 'settings.local.json'));
    assert.ok(!fs.existsSync(path.join(w.dir, '.claude', 'settings.local.json')), 'passed, never copied');
    const [comment] = w.comments;
    assert.match(comment, new RegExp(`\\n\\nContext: origin/main ${head} \\(v0\\.7\\.16\\), in \`~/${path.relative(w.home, w.dir)}\`\\n\\n`));
    assert.ok(!comment.includes(w.home), 'no home path on the issue');
    assert.equal(w.state, 'running');
  } finally {
    w.done();
  }
});

// protects: a second start of a train reusing a worktree left on an older main
test('#432 a second start of the same train moves its worktree to the fetched origin/main; a running conductor\'s is never moved', () => {
  const w = world({ local: false });
  try {
    w.tick();
    const first = w.git(w.dir, 'rev-parse', '--short', 'HEAD');
    assert.equal(flagOf(/** @type {string[]} */ (w.started()), '--settings'), null, 'no local settings, nothing passed');

    const later = w.advance();
    w.state = 'ready';
    fs.rmSync(filesOf(w.c).lock);
    w.calls.length = 0;
    assert.match(w.tick(), /not started: tmux train-708 is already open/);
    assert.equal(w.git(w.dir, 'rev-parse', '--short', 'HEAD'), first, 'its conductor runs: not moved');
    assert.ok(!w.calls.some((x) => x[0] === 'git' && x.includes(w.dir)), 'not even read');

    w.again();
    assert.match(w.tick(), new RegExp(`STARTED #708 .*; its conductor in ${w.shown(w.dir)} at origin/main ${later}$`));
    assert.equal(w.git(w.dir, 'rev-parse', '--short', 'HEAD'), later);
    assert.match(w.comments.at(-1) ?? '', new RegExp(`Context: origin/main ${later} \\(v0\\.7\\.16\\)`));
  } finally {
    w.done();
  }
});

// protects: a person's work in a reused folder discarded by the move, or a conductor started on top of it
test('#432 a reused worktree with a changed file, an untracked CLAUDE.md, a branch, or another repository in its place is refused and left as it was', () => {
  /** @type {Record<string, (w: ReturnType<typeof world>) => string>} each makes its case and names the file it wrote */
  const cases = {
    'a changed tracked file': (w) => (fs.appendFileSync(path.join(w.dir, 'CLAUDE.md'), 'mine\n'), 'CLAUDE.md'),
    'an untracked CLAUDE.md': (w) => (fs.mkdirSync(path.join(w.dir, 'notes')), fs.writeFileSync(path.join(w.dir, 'notes', 'CLAUDE.md'), 'my own rules\n'), 'notes/CLAUDE.md'),
    'a branch': (w) => (w.git(w.dir, 'checkout', '-q', '-b', 'mine'), 'CLAUDE.md'),
    'another repository': (w) => {
      w.git(w.primary, 'worktree', 'remove', w.dir);
      fs.mkdirSync(w.dir);
      w.git(w.dir, 'init', '-q', '-b', 'main');
      fs.writeFileSync(path.join(w.dir, 'CLAUDE.md'), 'another product\n');
      w.git(w.dir, 'add', '-A');
      w.git(w.dir, 'commit', '-qm', 'theirs');
      return 'CLAUDE.md';
    },
  };
  for (const [what, make] of Object.entries(cases)) {
    const w = world();
    try {
      w.tick();
      const file = make(w);
      const as = () => ({ head: w.git(w.dir, 'rev-parse', 'HEAD'), branch: runner('git', ['-C', w.dir, 'symbolic-ref', '-q', 'HEAD']).stdout, status: w.git(w.dir, 'status', '--porcelain'), text: fs.readFileSync(path.join(w.dir, file), 'utf8') });
      const before = as();
      w.advance();
      w.again();
      const line = w.tick();
      assert.match(line, new RegExp(`not started: its worktree ~/${path.relative(w.home, w.dir)} was neither made nor moved to origin/main, and nothing in it was changed \\(.+\\); reported$`), what);
      assert.ok(!line.includes(w.home), `${what}: no home path`);
      assert.deepEqual(as(), before, `${what}: left as it was`);
      assert.equal(w.started(), null, `${what}: nothing started`);
      assert.deepEqual([w.state, fs.existsSync(filesOf(w.c).lock)], ['ready', false], `${what}: still ready, nothing locked`);
      assert.match(w.comments.at(-1) ?? '', /^⚠️ \*\*The dispatcher did not start #708:\*\* its worktree ~\/\S+\/conductors\/708 was neither made nor moved/, `${what}: said on the train issue`);
    } finally {
      w.done();
    }
  }
});

/** The conductor's worktree: its commit, its release, what git sees changed in it. @param {ReturnType<typeof world>} w */
const treeOf = (w) => [w.git(w.dir, 'rev-parse', 'HEAD'), releaseIn(w.dir), w.git(w.dir, 'status', '--porcelain')];

// protects: a conductor started with no factory in its worktree, or on the release of an earlier start (integration)
test("[2752-7a44f6] a conductor's worktree, new or moved to another pin, holds that pin's release before the conductor starts, and a failed lay starts nothing", () => {
  const w = world();
  const run = w.run;
  /** @type {(string | null)[]} */
  const started = [];
  w.run = (cmd, args, opts) => {
    if (args[2] === 'new-session') started.push(releaseIn(w.dir));
    return run(cmd, args, opts);
  };
  const refused = (/** @type {string} */ line) => {
    assert.match(line, /not started: its worktree \S+ was neither made nor moved to origin\/main, and nothing in it was changed \(.*release 0\.9\.7 is not laid in ~\/\S+ \(rt lay --root ~\/\S+ lays it\): release 0\.9\.7 is not installed on this machine, .*\); reported$/);
    assert.deepEqual([w.started(), w.state, fs.existsSync(filesOf(w.c).lock)], [null, 'ready', false]);
  };
  try {
    w.release(pinned(unlayable('0.9.7')));
    refused(w.tick());
    assert.ok(!fs.existsSync(w.dir), 'a worktree made for nothing is removed');

    for (const version of ['0.9.0', '0.9.1']) {
      const head = w.release(pinned(installRelease(w.home, version)));
      w.again();
      assert.match(w.tick(), /STARTED #708 /);
      assert.deepEqual(treeOf(w), [head, version, '']);
    }
    assert.deepEqual(started, ['0.9.0', '0.9.1']);

    const before = treeOf(w);
    w.release(pinned(unlayable('0.9.7')));
    w.again();
    refused(w.tick());
    assert.deepEqual(treeOf(w), before);
  } finally {
    w.done();
  }
});

// protects: a rollback to a committed copy leaving the laid release's files as local changes, which refuse every later start (integration)
test('[2752-7a4373] a reused worktree that goes back from a pin to an older committed copy keeps no laid file, is clean and moves again; a checkout that fails puts the release back', () => {
  const w = world();
  const run = w.run;
  let fails = false;
  w.run = (cmd, args, opts) => (fails && args.includes('checkout') ? { ...ok(), status: 128, stderr: 'fatal: Unable to create index.lock' } : run(cmd, args, opts));
  const again = () => (w.again(), w.tick());
  try {
    const pin = pinned(installRelease(w.home, '0.9.0'));
    w.release(pin);
    w.tick();
    const before = treeOf(w);
    assert.equal(before[1], '0.9.0');

    const copy = { 'rational-trains.copy': 'source x\n', 'rational-trains/VERSION': '0.8.9\n' };
    const older = w.release(copy);
    const installed = { 'rational-trains/node_modules/pkg/index.js': 'x\n' };
    putAll(w.dir, installed);
    fails = true;
    assert.match(again(), /not started: .* did not move to origin\/main \(fatal: Unable to create index\.lock\)/);
    assert.deepEqual(treeOf(w), before);
    assert.ok(fs.existsSync(path.join(w.dir, Object.keys(installed)[0])), 'the packages installed there are kept');

    fails = false;
    assert.match(again(), /STARTED #708 /);
    assert.deepEqual(treeOf(w), [older, '0.8.9', '']);
    assert.deepEqual(fs.readdirSync(path.join(w.dir, 'rational-trains')), ['VERSION']);
    assert.deepEqual(fs.readdirSync(w.folder), ['708'], 'nothing is left beside it');

    const next = w.release(pin);
    assert.match(again(), /STARTED #708 /);
    assert.deepEqual(treeOf(w), [next, '0.9.0', '']);
  } finally {
    w.done();
  }
});

// protects: a train never started again once its refused folder was deleted by hand, git still listing it
test('#538 a conductor folder deleted by hand but still registered with git is made again, and its train starts', () => {
  const w = world();
  try {
    w.tick();
    fs.appendFileSync(path.join(w.dir, 'CLAUDE.md'), 'mine\n');
    w.again();
    assert.match(w.tick(), /has local changes.*; reported$/);
    fs.rmSync(w.dir, { recursive: true, force: true });
    const listed = () => w.git(w.primary, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l === `worktree ${w.dir}`).length;
    assert.equal(listed(), 1, 'still registered');
    const later = w.advance();
    w.again();
    assert.match(w.tick(), new RegExp(`STARTED #708 .*; its conductor in ${w.shown(w.dir)} at origin/main ${later}$`));
    assert.deepEqual([w.git(w.dir, 'status', '--porcelain'), listed()], ['', 1]);
  } finally {
    w.done();
  }
});

// protects: a new refusal of a conductor's folder held back as the one already reported, or one cause posted every tick
test('#538 each new cause of a refused conductor folder is reported once, never again on a later tick', () => {
  const w = world();
  try {
    w.tick();
    const refused = () => (w.again(), w.tick());
    fs.appendFileSync(path.join(w.dir, 'CLAUDE.md'), 'mine\n');
    assert.match(refused(), /has local changes.*; reported$/);
    assert.match(refused(), /has local changes.*; reported 2026-11-05T09:00:00\.000Z$/);
    w.git(w.dir, 'checkout', '-q', '--', 'CLAUDE.md');
    w.git(w.dir, 'checkout', '-q', '-b', 'mine');
    assert.match(refused(), /is on a branch.*; reported$/);
    assert.match(refused(), /is on a branch.*; reported 2026-11-05T09:00:00\.000Z$/);
    const notices = w.comments.filter((x) => x.startsWith('⚠️'));
    assert.deepEqual(notices.map((x) => /has local changes|is on a branch/.exec(x)?.[0]), ['has local changes', 'is on a branch']);

    fs.rmSync(w.folder, { recursive: true, force: true });
    const slow = (/** @type {number} */ ms) => conductorPlace(w.c, (cmd, args, o) => (args.includes('fetch') ? { status: 128, stdout: '', stderr: `fatal: Failed to connect to github.com port 443 after ${ms} ms`, error: null } : w.run(cmd, args, o)), 708, null, { dry: false, keyed: false });
    const [first, second] = [13045, 21012].map(slow);
    assert.match(String(first.stop), /after 13045 ms/);
    assert.equal(first.cause, second.cause, "a timeout's ms is no new cause");
  } finally {
    w.done();
  }
});

// protects: [1857-c19c3e] a first train stopped at "trust this folder?" for its own worktree while conductors/ above it is trusted
test("[1857-c19c3e] a start writes its worktree's own trust in the starting account's profile, keeping the rest, under a trusted conductors/ alone", () => {
  const w = world();
  try {
    const profile = path.join(w.home, '.claude.json');
    const was = { numStartups: 7, oauthAccount: { emailAddress: 'a@b.c' }, projects: { [w.primary]: { hasTrustDialogAccepted: true, allowedTools: ['Bash(ls)'] }, [w.folder]: { hasTrustDialogAccepted: true }, [w.dir]: { lastCost: 1.5, hasTrustDialogAccepted: false } } };
    fs.writeFileSync(profile, JSON.stringify(was), { mode: 0o600 });
    assert.match(w.tick(), new RegExp(`; wrote Claude Code's trust of ${w.shown(w.dir)} for main; its conductor in ${w.shown(w.dir)} at origin/main [0-9a-f]+$`));
    const now = JSON.parse(fs.readFileSync(profile, 'utf8'));
    assert.deepEqual(now, { ...was, ...FIRST_RUN, projects: { ...was.projects, [w.dir]: { lastCost: 1.5, hasTrustDialogAccepted: true } } }, 'the exact entry, its own fields and every other key kept, the first-run choices beside them (#2308)');
    assert.equal(fs.statSync(profile).mode & 0o777, 0o600);
    assert.deepEqual(fs.readdirSync(w.home).filter((f) => f.startsWith('.claude.json.')), [], 'no temporary file left');

    w.again();
    const second = w.tick();
    assert.match(second, new RegExp(`STARTED #708 .*; its conductor in ${w.shown(w.dir)} at origin/main [0-9a-f]+$`));
    assert.doesNotMatch(second, /trust of/, 'there: nothing written again');
    assert.deepEqual(JSON.parse(fs.readFileSync(profile, 'utf8')), now);
  } finally {
    w.done();
  }

  const family = world({ env: { RT_CLAUDE_ACCOUNTS: 'main=~/.claude,family=~/.claude-family' } });
  try {
    const dir = path.join(family.home, '.claude-family');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, '.credentials.json'), '{}');
    const linked = path.join(family.home, 'dotfiles-claude.json');
    fs.writeFileSync(linked, JSON.stringify({ projects: { [family.folder]: { hasTrustDialogAccepted: true } } }));
    fs.symlinkSync(linked, path.join(dir, '.claude.json'));
    const home = fs.readFileSync(path.join(family.home, '.claude.json'), 'utf8');
    assert.match(family.tick(), /wrote Claude Code's trust of \S+ for family; its conductor in/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, '.claude.json'), 'utf8')).projects[family.dir]?.hasTrustDialogAccepted, true, "the starting account's own profile");
    assert.ok(fs.lstatSync(path.join(dir, '.claude.json')).isSymbolicLink(), 'a linked profile stays linked, its file written');
    assert.equal(fs.readFileSync(path.join(family.home, '.claude.json'), 'utf8'), home, "the home's profile untouched");
  } finally {
    family.done();
  }
});

// protects: [1857-c19c3e] a trust lost to another deployment's start, or a Claude Code session's write lost to it, as the profile was written without its lock
test("[1857-c19c3e] the trust is written under Claude Code's own lock on the profile: one held writes nothing and says so, a stale one is taken", () => {
  const w = world();
  try {
    const profile = path.join(w.home, '.claude.json');
    const lock = `${profile}.lock`;
    const before = fs.readFileSync(profile, 'utf8');
    fs.mkdirSync(lock);
    assert.match(w.tick(), /; Claude Code's trust of \S+ not written for main \(~\/\.claude\.json\.lock is held\): its "trust this folder\?" may stand in the pane; its conductor in /);
    assert.equal(fs.readFileSync(profile, 'utf8'), before);
    assert.ok(fs.existsSync(lock), "another writer's lock is left to it");

    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(lock, old, old);
    w.again();
    assert.match(w.tick(), /; wrote Claude Code's trust of \S+ for main; its conductor in /);
    assert.equal(JSON.parse(fs.readFileSync(profile, 'utf8')).projects[w.dir]?.hasTrustDialogAccepted, true);
    assert.ok(!fs.existsSync(lock), 'its own lock taken over and removed');
  } finally {
    w.done();
  }
});

// protects: [1857-c19c3e] a dry run that writes a profile, or a start stopped by a profile it cannot write
test('[1857-c19c3e] a dry run writes no trust and says it would; an unwritable profile is said and the conductor starts all the same', () => {
  const w = world();
  try {
    const profile = path.join(w.home, '.claude.json');
    const before = fs.readFileSync(profile, 'utf8');
    const dry = tick({ c: w.c, run: w.run, notify: () => true, sleep: () => {}, now: NOW, repo: () => NO_REPO, dry: true });
    assert.match(dry, new RegExp(`would make its worktree ${w.shown(w.dir)} at origin/main; would write Claude Code's trust of ${w.shown(w.dir)} for main`));
    assert.equal(fs.readFileSync(profile, 'utf8'), before);

    fs.mkdirSync(path.join(w.home, `.claude.json.rt-${process.pid}`));
    const line = w.tick();
    assert.match(line, new RegExp(`STARTED #708 .*; Claude Code's trust of ${w.shown(w.dir)} not written for main \\(.+\\): its "trust this folder\\?" may stand in the pane; its conductor in ${w.shown(w.dir)} at origin/main [0-9a-f]+$`));
    assert.ok(!line.includes(w.home), 'no home path');
    assert.equal(flagOf(/** @type {string[]} */ (w.started()), '-c'), w.dir);
    assert.match(w.comments[0], /\nContext: origin\/main \S+ \(v0\.7\.16\), in `~\/\S+` \(Claude Code's trust of ~\/\S+ not written for main \(.+\): its "trust this folder\?" may stand in the pane\)\n/);
    assert.equal(fs.readFileSync(profile, 'utf8'), before);
  } finally {
    w.done();
  }
});

// protects: a conductor stopped at "trust this folder?" at night, or an upgrade's first train refused for a trust it never had
test('#432 an account that does not trust the conductors\' folder starts in the primary checkout, its comment says why, and never refuses', () => {
  const w = world({ trust: 'primary' });
  try {
    const line = w.tick();
    assert.match(line, /STARTED #708 on 🟢: tmux train-708, the lock taken, #708 running; Claude access: subscription; plan vs main c0ffee00: no touches, no Baseline line, no Version line$/);
    const args = /** @type {string[]} */ (w.started());
    assert.equal(flagOf(args, '-c'), w.primary);
    assert.equal(flagOf(args, '--settings'), null, 'the primary loads its own local settings');
    assert.ok(!fs.existsSync(w.dir), 'no worktree made');
    const head = w.git(w.primary, 'rev-parse', '--short', 'HEAD');
    const folder = `~/${path.relative(w.home, w.folder)}`;
    assert.match(w.comments[0], new RegExp(`\\n\\nContext: the primary checkout ${head} \\(v0\\.7\\.16\\), in \`${w.primary}\` \\(conductors' folder not trusted for main: open claude in ${folder} once and accept "trust this folder\\?"\\)\\n\\n`));
  } finally {
    w.done();
  }
});

// protects: the trust read from the home's ~/.claude.json while the conductor starts on another account
test("#432 the trust is the starting account's own: a second account's .claude.json decides, and its command is named", () => {
  const w = world({ env: { RT_CLAUDE_ACCOUNTS: 'main=~/.claude,family=~/.claude-family' } });
  try {
    const family = path.join(w.home, '.claude-family');
    fs.mkdirSync(family);
    fs.writeFileSync(path.join(family, '.credentials.json'), '{}');
    const line = w.tick();
    assert.match(line, /on the Claude account family \(the only one signed in\)/);
    assert.equal(flagOf(/** @type {string[]} */ (w.started()), '-c'), w.primary, "the home's trust is not family's");
    assert.match(w.comments[0], /\(conductors' folder not trusted for family: open CLAUDE_CONFIG_DIR=~\/\.claude-family claude in ~\/\S+\/conductors once and accept "trust this folder\?"\)/);

    fs.writeFileSync(path.join(family, '.claude.json'), JSON.stringify({ projects: { [w.folder]: { hasTrustDialogAccepted: true } } }));
    w.again();
    assert.match(w.tick(), new RegExp(`STARTED #708 .*; its conductor in ${w.shown(w.dir)} at origin/main [0-9a-f]+$`));
    assert.equal(flagOf(/** @type {string[]} */ (w.started()), '-c'), w.dir);
  } finally {
    w.done();
  }
});

// protects: #1098 a conductor that inherits CLAUDE_CONFIG_DIR=~/.claude reads ~/.claude/.claude.json, so its trust is never judged by ~/.claude.json
test("#1098 the trust is read where the starting Claude reads it: $CLAUDE_CONFIG_DIR/.claude.json once it names the account's folder, ~/.claude too", () => {
  const w = world({ trust: null });
  try {
    const account = path.join(w.home, '.claude');
    fs.mkdirSync(account);
    fs.writeFileSync(path.join(account, '.claude.json'), JSON.stringify({ projects: { [w.folder]: { hasTrustDialogAccepted: true } } }));
    assert.equal(trusts(w.home, account, w.folder), false, 'no CLAUDE_CONFIG_DIR: ~/.claude.json');
    assert.equal(trusts(w.home, account, w.folder, account), true);
    assert.equal(trusts(w.home, account, w.folder, path.join(w.home, '.claude-family')), false, 'another folder named');
    const at = (/** @type {{ name: string, dir: string } | null} */ given) => conductorPlace({ ...w.c, env: { ...w.c.env, CLAUDE_CONFIG_DIR: account } }, w.run, 708, given, { dry: true, keyed: false }).dir;
    assert.equal(at(null), w.dir, "the tick's own account keeps the tick's CLAUDE_CONFIG_DIR");
    assert.equal(at({ name: 'main', dir: account }), w.primary, 'an account given starts with it unset, on ~/.claude.json');
  } finally {
    w.done();
  }
});

// protects: an API-key conductor whose one --settings would drop either its key helper or the primary's permissions
test('#432 on an API key with local settings in the primary the conductor starts there, its key helper kept', () => {
  const w = world();
  try {
    const place = conductorPlace(w.c, w.run, 708, null, { dry: false, keyed: true });
    assert.deepEqual([place.stop, place.dir, place.flags], [undefined, w.primary, []]);
    assert.equal(place.context, `Context: the primary checkout ${w.git(w.primary, 'rev-parse', '--short', 'HEAD')} (v0.7.16), in \`${w.primary}\` (the API key's helper is claude's one --settings, and the primary loads ${path.join(w.primary, '.claude', 'settings.local.json')} itself)`);
    assert.ok(!fs.existsSync(w.dir));
    const without = world({ local: false });
    try {
      assert.equal(conductorPlace(without.c, without.run, 708, null, { dry: false, keyed: true }).dir, without.dir, 'no local settings: its worktree, the helper the one --settings');
    } finally {
      without.done();
    }
  } finally {
    w.done();
  }
});

// protects: a dry run that makes or moves a worktree, or hides before the go that a conductor would fall back
test('#432 a dry run says where the conductor would start and makes nothing', () => {
  const dry = (/** @type {ReturnType<typeof world>} */ w) => tick({ c: w.c, run: w.run, notify: () => true, sleep: () => {}, now: NOW, repo: () => NO_REPO, dry: true });
  const w = world();
  const untrusted = world({ trust: 'primary' });
  try {
    assert.match(dry(w), new RegExp(`would start #708: .* -c ${w.dir} .*; would make its worktree ${w.shown(w.dir)} at origin/main`));
    assert.ok(!fs.existsSync(w.folder), 'nothing made');
    assert.match(dry(untrusted), new RegExp(`would start #708: .* -c ${untrusted.primary} .*; would start its conductor in the primary checkout \\(conductors' folder not trusted for main: open claude in ${untrusted.shown(untrusted.folder)} once`));
    assert.ok(!untrusted.calls.some((x) => x[0] === 'git'), 'a dry run reads no commit for a comment it does not post');
  } finally {
    w.done();
    untrusted.done();
  }
});

// protects: a conductor in a linked worktree that reads no rational-trains.env, or another one than the primary's
test("#432 the conductor's tools resolve the same settings from its worktree as from the primary", () => {
  const w = world();
  try {
    w.tick();
    const [inPrimary, inWorktree] = [w.primary, w.dir].map((root) => loadSettings({ env: { HOME: w.home }, root, repoRoot: root, localDir: null }));
    assert.deepEqual([inWorktree.envFile(), inPrimary.envFile()], [path.join(w.primary, 'rational-trains.env'), path.join(w.primary, 'rational-trains.env')]);
    assert.deepEqual([inWorktree.get('repoName'), inPrimary.get('repoName')], ['from-the-primary', 'from-the-primary']);
  } finally {
    w.done();
  }
});

// protects: a finished train's worktree kept forever, or a running, edited or occupied one removed
test('#432 the reaper removes a finished train\'s clean conductor worktree and keeps a running, edited, occupied or unread one', () => {
  const w = world();
  try {
    const add = (/** @type {number} */ n) => {
      const dir = path.join(w.folder, String(n));
      w.git(w.primary, 'worktree', 'add', '-q', '--detach', dir, 'origin/main');
      return dir;
    };
    const [older, running, edited, occupied, holding] = [700, 701, 702, 703, 704].map(add);
    fs.appendFileSync(path.join(edited, 'CLAUDE.md'), 'mine\n');
    const sandbox = path.join(holding, '.claude', 'worktrees', 'agent-abc123');
    w.git(w.primary, 'worktree', 'add', '-q', '-b', 'worktree-agent-abc123', sandbox, 'origin/main');
    const snapshot = path.join(stateDir(w.home, w.c.deployment), 'snapshot.json');
    fs.mkdirSync(path.dirname(snapshot), { recursive: true });
    const write = (/** @type {boolean} */ read) => fs.writeFileSync(snapshot, JSON.stringify({ journal: { ok: read }, trains: [{ train: 701, state: 'running' }, { train: 702, state: 'arrived' }, { train: 703, state: 'closed' }, { train: 704, state: 'arrived' }] }));
    const reader = { git: (/** @type {string[]} */ args, opts = {}) => runner('git', args, { timeout: 60_000, ...opts }), gh: () => '[]', cwds: () => [], alive: () => true, accounts: () => [], repo: () => REPO, clock: () => NOW.getTime(), session: (/** @type {number} */ n) => n === 703, free: () => null };
    const run = (/** @type {boolean} */ apply) => reap({ checkout: w.primary, apply, hours: 24, prefix: 'acme-wt-', reader, conductors: w.folder, snapshot });
    const lineOf = (/** @type {{ lines: string[] }} */ r, /** @type {string} */ dir) => r.lines.find((l) => l.split(': ')[0].endsWith(` ${dir}`));

    write(false);
    const unread = run(true);
    for (const dir of [older, running, edited, occupied]) assert.equal(lineOf(unread, dir), `kept ${dir}: the trains' states could not be read (snapshot.json: no journal read)`);

    write(true);
    const r = run(true);
    assert.equal(lineOf(r, older), `REMOVED ${older}: #700 is no open train and no session of it runs`);
    assert.equal(lineOf(r, running), `kept ${running}: #701 is running`);
    assert.equal(lineOf(r, edited), `kept ${edited}: a tracked change or an untracked file`);
    assert.equal(lineOf(r, occupied), `kept ${occupied}: its tmux session train-703 is open`);
    assert.equal(lineOf(r, holding), `kept ${holding}: the worktree ${sandbox} is inside it`);
    assert.equal(lineOf(r, sandbox), `kept ${sandbox}: no subagents/agent-abc123.jsonl under any Claude account's projects/`, "a lane's sandbox under a conductor is judged as one");
    assert.deepEqual([older, running, edited, occupied, holding].map((d) => fs.existsSync(d)), [false, true, true, true, true]);
  } finally {
    w.done();
  }
});

// protects: --check reading ✅ while every conductor falls back to the primary, ❌ that refuses an update before the folder is made, or hiding a running conductor's commit
test("#432 --check reads the conductors' folder, its trust in every account, and a running conductor's commit against origin/main", () => {
  const w = world({ trust: null });
  try {
    const accounts = [{ name: 'main', dir: path.join(w.home, '.claude') }];
    const verdict = () => conductorsVerdict({ home: w.home, deployment: w.c.deployment, accounts, stateDir: w.c.stateDir, git: (args) => (({ status, stdout }) => (status === 0 ? stdout : null))(runner('git', args)), install: 'node train/setup/wizard.mjs --only machine-install' });
    const missing = verdict();
    assert.deepEqual([missing.ok, missing.warn], [true, true], '#532: ⚠️, never ❌');
    assert.match(missing.note, /\(not made yet: the wizard's machine-install step makes it, node train\/setup\/wizard\.mjs --only machine-install\): main does not trust it \(open claude in \S+ once and accept "trust this folder\?"\), so its conductors start in the primary checkout$/);
    fs.mkdirSync(w.folder, { recursive: true });
    assert.deepEqual(verdict(), { ok: true, warn: true, note: `${w.folder}: main does not trust it (open claude in ${w.folder} once and accept "trust this folder?"), so its conductors start in the primary checkout` });

    fs.writeFileSync(path.join(w.home, '.claude.json'), JSON.stringify({ projects: { [w.folder]: { hasTrustDialogAccepted: true } } }));
    w.tick();
    const at = w.git(w.dir, 'rev-parse', '--short', 'HEAD');
    w.advance();
    w.git(w.primary, 'fetch', '-q', 'origin');
    assert.deepEqual(verdict(), { ok: true, note: `${w.folder}, trusted in every account (main); #708's conductor runs in its worktree at ${at}, 1 commit(s) behind origin/main as last fetched` });
    w.git(w.primary, 'worktree', 'remove', w.dir);
    assert.match(verdict().note, /; #708's conductor runs in the primary checkout$/);
  } finally {
    w.done();
  }
});

// protects: a --move-state that leaves the conductors' worktrees behind in the old root
test('#432 the conductors\' folder is the deployment\'s state, moved with it', () => {
  assert.match('conductors', OWN_STATE);
  assert.equal(conductorsDir('/home/x', null), path.join(stateDir('/home/x', null), 'conductors'));
  assert.equal(conductorsDir('/home/x', 'rd'), path.join(stateDir('/home/x', 'rd'), 'conductors'));
});
