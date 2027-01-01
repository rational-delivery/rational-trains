// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { changesOf, checkPlan, gitRepo, isStale, meet, patternOf, planComment, planSummary } from '../../train/plan-check.mjs';
import { baselineOf, config, filesOf, planCheck, planOf, runner, tick } from '../../train/dispatch.mjs';
import { releaseThrough, unsetRelease } from './release-facts.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { OLD_MACHINE_NAMES } from '../../lib/settings.mjs';
import { COMMENTED, issueSaid } from '../../ci/test/fixtures/issue-gh.mjs';

const root = productRoot();
const NOW = new Date('2026-10-16T09:00:00Z');

function standIn() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-check-'));
  const origin = path.join(tmp, 'origin.git');
  const work = path.join(tmp, 'work');
  const clone = path.join(tmp, 'dispatcher');
  const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_COMMITTER_DATE: process.env.GIT_COMMITTER_DATE ?? '' } }).trim();
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  fs.mkdirSync(work);
  git(work, 'init', '-q', '-b', 'main');
  git(work, 'remote', 'add', 'origin', origin);
  const w = { tmp, origin, work, clone, git };
  w.write = (files) => {
    for (const [name, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(work, name)), { recursive: true });
      fs.writeFileSync(path.join(work, name), text);
    }
  };
  // A commit dated `at` (both dates, so the baseline's age is the test's own), pushed to origin's main.
  w.commit = (message, at = '2026-10-14T09:00:00Z') => {
    git(work, 'add', '-A');
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-qm', message, '--allow-empty'], { cwd: work, env: { ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at } });
    git(work, 'push', '-q', 'origin', 'main');
    return git(work, 'rev-parse', 'HEAD');
  };
  w.cloneIt = () => execFileSync('git', ['clone', '-q', origin, clone], { stdio: 'ignore' });
  w.run = (args) => {
    const r = spawnSync('git', ['-C', clone, ...args], { encoding: 'utf8' });
    return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error ? r.error.message : null };
  };
  w.done = () => fs.rmSync(tmp, { recursive: true, force: true });
  return w;
}

function movedWorld({ version = '0.5.18.0' } = {}) {
  const w = standIn();
  w.write({
    VERSION: '0.5.17.1\n',
    'apps/web/src/context/UserContext.js': 'u\n',
    'apps/web/src/pages/holdings/Holdings.js': 'h\n',
    'apps/web/src/pages/property/index.js': 'p\n',
    'apps/web/src/utils/redact.js': 'r\n',
    'apps/web/src/utils/sessionEnd.js': 's\n',
    'tools/train/dispatch.mjs': 'd\n',
    'tools/train/signal.mjs': 's\n',
    'docs/designs/train-dispatcher.md': 'doc\n',
  });
  w.baseline = w.commit('the forming');
  w.git(w.work, 'mv', 'tools/train', 'rational-trains-train-tmp');
  fs.mkdirSync(path.join(w.work, 'rational-trains'), { recursive: true });
  w.git(w.work, 'mv', 'rational-trains-train-tmp', 'rational-trains/train');
  w.commit('One Journal: tools/ -> rational-trains/', '2026-10-15T09:00:00Z');
  w.git(w.work, 'rm', '-q', 'apps/web/src/utils/redact.js');
  w.commit('redact.js goes', '2026-10-15T10:00:00Z');
  w.write({ VERSION: `${version}\n` });
  w.head = w.commit('v0.5.18.0 release', '2026-10-15T11:00:00Z');
  w.cloneIt();
  return w;
}

const bodyOf = ({ baseline, version = '0.5.19', rows }) =>
  [
    `Baseline: \`origin/main\` = \`${baseline}\` (**v0.5.17.1**), re-read at the start.`,
    '',
    '**Kind:** standard',
    '',
    `**Version:** ${version}. The train branch is \`train/${version}\`.`,
    '',
    '**State:** ready',
    '',
    '| # | car | depends on | touches | developer effort | status |',
    '|---|---|---|---|---|---|',
    ...rows.map(([n, car, touches]) => `| ${n} | #${car}: a car | — | ${touches} | high | ⏳ |`),
    '',
  ].join('\n');

const ROWS = [
  [1, 801, '`tools/train/**`, `context/UserContext.js`'],
  [2, 802, '`utils/redact.js`'],
  [3, 803, '`rational-trains/train/plan-check.mjs`, `docs/designs/train-dispatcher.md`, stand-in repository tests'],
  [4, 804, '`Holdings.js`, `pages/property/**`'],
];

test('#1070 a moved folder, a deleted file, a new file and the shorthand, against a stand-in repository', () => {
  const w = movedWorld();
  try {
    const plan = planOf(bodyOf({ baseline: w.baseline.slice(0, 8), rows: ROWS }), 970);
    assert.equal(plan.baseline, w.baseline.slice(0, 8));
    assert.equal(plan.version, '0.5.19');
    const r = checkPlan(plan, gitRepo({ git: w.run }), { now: NOW });
    assert.equal(r.head, w.head, 'the commit read is the fetched main');
    assert.deepEqual(r.baseline, { said: w.baseline.slice(0, 8), sha: w.baseline, behind: 3, age: '2 d', why: null });
    assert.equal(r.checked, 7);
    assert.deepEqual(r.stale, [
      { car: 801, touch: 'tools/train/**', kind: 'moved', to: ['rational-trains/train/**'] },
      { car: 802, touch: 'utils/redact.js', kind: 'deleted', to: [] },
    ]);
    assert.deepEqual(r.unplaced, [{ car: 803, touch: 'rational-trains/train/plan-check.mjs' }], 'a file the car creates is no staleness');
    assert.deepEqual(r.emptied, [802], 'only the car with nothing left on main');
    assert.deepEqual(r.version, { said: '0.5.19', kind: 'train', main: '0.5.18.0', expected: '0.5.19.0', ok: true, why: null });
    assert.equal(isStale(r), true);

    const summary = planSummary(r);
    assert.equal(summary, `plan vs main ${w.head.slice(0, 8)} STALE: 2 planned paths not on main (#801 tools/train/** moved to rational-trains/train/**, #802 utils/redact.js deleted since the baseline), re-read the brief of #802 before it starts, 1 on neither main nor the baseline (new files?), baseline ${w.baseline.slice(0, 8)} 3 commits, 2 d behind, Version 0.5.19 agrees (next --train)`);
    assert.doesNotMatch(summary, /[;|`]/, 'one clause of the log line');

    const comment = planComment(r);
    assert.match(comment, new RegExp(`^\\*\\*The plan, checked against \`origin/main\` = \`${w.head.slice(0, 8)}\`\\*\\*, which the train branch is cut from: ⚠️ 2 of 7 planned paths are not on main\\. The train starts all the same; the conductor resolves this list before the first car`));
    assert.match(comment, /\n- #801: `tools\/train\/\*\*` moved to `rational-trains\/train\/\*\*`\n- #802: `utils\/redact\.js` deleted since the baseline\n- \*\*#802: none of its planned paths is on main: its brief is re-read before it starts\.\*\*\n/);
    assert.match(comment, /\n- 1 path on neither main nor the baseline, so a file its car will create, or a typo: #803 `rational-trains\/train\/plan-check\.mjs`\n/);
    assert.match(comment, new RegExp(`\\n- the baseline \`${w.baseline.slice(0, 8)}\` is 3 commits and 2 d behind\\n- \\*\\*Version:\\*\\* 0\\.5\\.19 is \`versions\\.mjs next --train\` from main's 0\\.5\\.18\\.0$`));
  } finally {
    w.done();
  }
});

test('#1070 a clean plan is one line', () => {
  const w = movedWorld();
  try {
    const rows = [[1, 801, '`rational-trains/train/**`, `context/UserContext.js`'], [2, 804, '`Holdings.js`, `pages/property/**`, `docs/designs/train-dispatcher.md`']];
    const r = checkPlan(planOf(bodyOf({ baseline: w.baseline.slice(0, 8), rows })), gitRepo({ git: w.run }), { now: NOW });
    assert.equal(isStale(r), false);
    const comment = planComment(r);
    assert.doesNotMatch(comment, /\n/, 'one line');
    assert.equal(comment, `**The plan, checked against \`origin/main\` = \`${w.head.slice(0, 8)}\`**, which the train branch is cut from: ✅ all 5 planned paths on main · the baseline \`${w.baseline.slice(0, 8)}\` is 3 commits and 2 d behind · **Version:** 0.5.19 is \`versions.mjs next --train\` from main's 0.5.18.0.`);
    assert.equal(planSummary(r), `plan vs main ${w.head.slice(0, 8)}: all 5 planned paths on main, baseline ${w.baseline.slice(0, 8)} 3 commits, 2 d behind, Version 0.5.19 agrees (next --train)`);
  } finally {
    w.done();
  }
});

test('#1070 a Version line that disagrees with versions.mjs next', () => {
  const w = movedWorld({ version: '0.5.19.0' });
  try {
    const rows = [[1, 801, '`rational-trains/train/**`']];
    const r = checkPlan(planOf(bodyOf({ baseline: w.baseline.slice(0, 8), rows })), gitRepo({ git: w.run }), { now: NOW });
    assert.deepEqual(r.version, { said: '0.5.19', kind: 'train', main: '0.5.19.0', expected: '0.5.20.0', ok: false, why: null });
    assert.equal(isStale(r), true, 'a version that disagrees is something to resolve');
    assert.match(planComment(r), /: ⚠️ the \*\*Version:\*\* line disagrees\. .*\n- ⚠️ \*\*Version:\*\* says 0\.5\.19, but `versions\.mjs next --train` from main's 0\.5\.19\.0 is 0\.5\.20\.0$/s);
    assert.match(planSummary(r), / STALE: all 1 planned path on main, .*, Version 0\.5\.19, but next --train is 0\.5\.20\.0$/);
    const cart = checkPlan(planOf(bodyOf({ baseline: w.baseline.slice(0, 8), version: '0.5.19.1', rows })), gitRepo({ git: w.run }), { now: NOW });
    assert.deepEqual([cart.version.kind, cart.version.expected, cart.version.ok], ['manual', '0.5.19.1', true]);
    const phase = checkPlan(planOf(bodyOf({ baseline: w.baseline.slice(0, 8), version: '0.6.0', rows })), gitRepo({ git: w.run }), { now: NOW });
    assert.deepEqual([phase.version.expected, phase.version.ok], ['0.6.0.0', true]);
  } finally {
    w.done();
  }
});

test('#1070 no readable baseline: the moves come from main’s own history', () => {
  const w = movedWorld();
  try {
    const body = bodyOf({ baseline: 'x', rows: ROWS }).replace(/^Baseline: .*$/m, 'Baseline: `origin/main` at the start, **re-read then**.');
    assert.equal(baselineOf(body), null);
    const r = checkPlan(planOf(body), gitRepo({ git: w.run }), { now: NOW });
    assert.equal(r.baseline.why, 'no readable `Baseline:` line');
    assert.deepEqual(r.stale.map((s) => [s.car, s.kind, s.to]), [[801, 'moved', ['rational-trains/train/**']], [802, 'deleted', []]]);
    assert.deepEqual(r.unplaced.map((u) => u.touch), ['rational-trains/train/plan-check.mjs']);
    assert.match(planComment(r), /\n- the baseline: no readable `Baseline:` line; a missing path is read against main's renames and deletions of the last 90 days\n/);
    assert.match(planSummary(r), /, 1 on neither main nor main's recent history \(new files\?\), Version 0\.5\.19 agrees \(next --train\), no Baseline line$/);

    const gone = checkPlan(planOf(bodyOf({ baseline: 'deadbeef', rows: ROWS })), gitRepo({ git: w.run }), { now: NOW });
    assert.equal(gone.baseline.why, '`deadbeef` is not in the fetched history');
    assert.equal(gone.baseline.sha, null);
    assert.deepEqual(gone.stale.map((s) => s.kind), ['moved', 'deleted']);
    assert.match(planSummary(gone), /, baseline deadbeef unreadable, /);
  } finally {
    w.done();
  }
});

/** A commit date `days` before the real clock: git's `--since=90.days` reads that clock, so these never age out. */
const daysAgo = (days) => new Date(Date.now() - days * 86_400_000).toISOString();

test('#1109 a rename chain is followed to main, and a rename then a deletion is deleted', () => {
  const w = standIn();
  try {
    w.write({ VERSION: '0.5.18.0\n', 'tools/check.mjs': 'the check, long enough to be renamed\n', 'tools/gone.mjs': 'the gone one, long enough too\n', 'tools/lane/a.mjs': 'lane a, its own words\n', 'tools/lane/b.mjs': 'lane b, its own words\n', 'tools/back.mjs': 'the one that comes back, its words\n', 'rational-trains/back.mjs': 'an older file of that name, other words\n', 'docs/x.md': 'x\n' });
    w.commit('the forming', daysAgo(5));
    fs.mkdirSync(path.join(w.work, 'rational-trains'), { recursive: true });
    w.git(w.work, 'mv', 'tools/check.mjs', 'rational-trains/check.mjs');
    w.git(w.work, 'mv', 'tools/gone.mjs', 'rational-trains/gone.mjs');
    w.git(w.work, 'mv', 'tools/lane', 'rational-trains/lane');
    fs.mkdirSync(path.join(w.work, 'rational-trains/train'), { recursive: true });
    w.git(w.work, 'mv', 'rational-trains/back.mjs', 'rational-trains/train/back.mjs');
    w.commit('the first move', daysAgo(4));
    w.git(w.work, 'mv', 'rational-trains/check.mjs', 'rational-trains/train/check.mjs');
    w.git(w.work, 'mv', 'rational-trains/lane', 'rational-trains/train/lane');
    w.git(w.work, 'mv', 'tools/back.mjs', 'rational-trains/back.mjs');
    w.commit('the second move', daysAgo(3));
    w.git(w.work, 'rm', '-q', 'rational-trains/gone.mjs', 'rational-trains/back.mjs');
    w.write({ 'rational-trains/check.mjs': 'a newcomer under the old name, with words of its own\n' });
    w.commit('gone.mjs goes', daysAgo(2));
    w.cloneIt();
    const rows = [[1, 801, '`tools/check.mjs`'], [2, 802, '`tools/gone.mjs`'], [3, 803, '`tools/lane/**`'], [4, 804, '`tools/back.mjs`']];
    const body = bodyOf({ baseline: 'x', version: '0.5.19', rows }).replace(/^Baseline: .*$/m, 'Baseline: `origin/main` at the start.');
    const r = checkPlan(planOf(body), gitRepo({ git: w.run }), { now: NOW });
    assert.equal(r.baseline.why, 'no readable `Baseline:` line');
    assert.deepEqual(
      r.stale.map((s) => [s.car, s.kind, s.to]),
      [
        [801, 'moved', ['rational-trains/train/check.mjs']],
        [802, 'deleted', []],
        [803, 'moved', ['rational-trains/train/lane/**']],
        [804, 'deleted', []],
      ],
    );
    assert.match(planComment(r), /\n- #801: `tools\/check\.mjs` moved to `rational-trains\/train\/check\.mjs`\n- #802: `tools\/gone\.mjs` deleted since the baseline\n/);

    const base = w.git(w.clone, 'rev-list', '--max-parents=0', 'HEAD');
    const withBase = checkPlan(planOf(bodyOf({ baseline: base.slice(0, 8), rows })), gitRepo({ git: w.run }), { now: NOW });
    assert.deepEqual(withBase.stale.map((s) => [s.car, s.kind, s.to]), [[801, 'moved', ['rational-trains/train/check.mjs']], [802, 'deleted', []], [803, 'moved', ['rational-trains/train/lane/**']], [804, 'deleted', []]]);
  } finally {
    w.done();
  }
});

test('#1070 the patterns, the baseline line and git’s change list', () => {
  assert.deepEqual(patternOf('pages/property/**'), { touch: 'pages/property/**', dir: 'pages/property/', after: '**' });
  assert.deepEqual(patternOf('watchlist/'), { touch: 'watchlist/', dir: 'watchlist/', after: '' });
  assert.deepEqual(patternOf('./a/b.js'), { touch: './a/b.js', path: 'a/b.js' });
  assert.deepEqual(patternOf('Holdings.js'), { touch: 'Holdings.js', name: 'Holdings.js' });
  assert.equal(patternOf('**'), null);
  assert.equal(patternOf('*.md'), null);
  assert.ok(meet(patternOf('context/x.js'), 'apps/web/src/context/x.js'));
  assert.equal(meet(patternOf('context/x.js'), 'apps/web/src/mycontext/x.js'), null, 'a folder boundary');
  assert.equal(meet(patternOf('pages/property/**'), 'apps/web/src/mypages/property/a.js'), null);
  assert.deepEqual(meet(patternOf('pages/property/**'), 'apps/web/src/pages/property/a/b.js'), { start: 13, rest: 'a/b.js' });
  assert.ok(meet(patternOf('context/user'), 'apps/web/src/context/user/x.js'), 'a folder named without its slash');
  assert.equal(meet(patternOf('Holdings.js'), 'apps/web/src/pages/MyHoldings.js'), null);

  assert.equal(baselineOf('Baseline: `origin/main` = `7e18f697` (**v0.5.17.1**), re-read at the start.'), '7e18f697');
  assert.equal(baselineOf('**Baseline:** origin/main = 7E18F697ABCDEF0'), '7e18f697abcdef0');
  assert.equal(baselineOf('Baseline: `origin/main` = `<sha>`, **v<its VERSION>**.'), null, "the template's placeholder");
  assert.equal(baselineOf('no line here'), null);

  assert.deepEqual(changesOf('R100\0a/x.js\0b/x.js\0D\0c.js\0M\0d.js\0'), [
    { status: 'R', from: 'a/x.js', to: 'b/x.js' },
    { status: 'D', from: 'c.js', to: null },
    { status: 'M', from: 'd.js', to: null },
  ]);
  // git log --format= puts a newline between commits.
  assert.deepEqual(changesOf('\nR090\0a\0b\0\nD\0c\0'), [{ status: 'R', from: 'a', to: 'b' }, { status: 'D', from: 'c', to: null }]);
});

function dispatcher(w, { body, signal = [0, "#970 🟢 green: Uncoupled Cars 0.5.19 may start (the owner's go and all six conditions hold)\n"], bodies = {}, env = {} } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-dispatch-'));
  const d = { home, calls: [], comments: [], sessions: new Set() };
  d.c = config({ HOME: home, DISPATCH_CHECKOUT: '/repo/primary', DISPATCH_SOURCE: w.clone, DISPATCH_SIGNAL: 'SIGNAL', DISPATCH_GH: 'GH', DISPATCH_TMUX: 'TMUX', DISPATCH_CLAUDE: '/home/x/.local/bin/claude', DISPATCH_START_CHECK_MS: '0', ...env });
  const states = { 970: 'ready' };
  d.run = (cmd, args, opts = {}) => {
    d.calls.push([cmd, ...args].join(' '));
    const r = (status, stdout = '', stderr = '') => ({ status, stdout, stderr, error: null });
    if (cmd === 'SIGNAL' && args[0] === '--set-state') return (states[args[1]] = args[2]), r(0);
    if (cmd === 'SIGNAL') return r(signal[0], signal[1]);
    if (cmd === 'GH' && args[1] === 'view') {
      const n = Number(args[2]);
      if (n === 970) return r(0, issueSaid(body.replace(/\*\*State:\*\* \w+/, `**State:** ${states[970]}`)));
      return bodies[n] ? r(0, issueSaid(bodies[n])) : r(1, '', 'no issue');
    }
    if (cmd === 'GH' && args[1] === 'comment') return d.comments.push([Number(args[2]), opts.input]), r(0, COMMENTED);
    if (cmd === 'TMUX' && args[2] === 'has-session') return r(d.sessions.has(args[4].replace(/^=/, '')) ? 0 : 1, '', 'no server running');
    if (cmd === 'TMUX' && args[2] === 'new-session') return d.sessions.add(args[args.indexOf('-s') + 1]), r(0);
    if (cmd === 'TMUX' && args[2] === 'list-sessions') return r(1, '', `no server running on /tmp/tmux-1000/${OLD_MACHINE_NAMES.socket}\n`);
    if (cmd === d.c.git) return runner(cmd, args);
    throw new Error(`unexpected call: ${cmd} ${args.join(' ')}`);
  };
  d.tick = (over = {}) => tick({ c: d.c, run: d.run, notify: () => true, sleep: () => {}, now: NOW, ...over });
  d.started = () => d.calls.find((c) => c.includes(' new-session '));
  d.done = () => fs.rmSync(home, { recursive: true, force: true });
  return d;
}

test('#1070 a tick starts a stale train all the same, and says what went stale', () => {
  const w = movedWorld();
  const d = dispatcher(w, { body: bodyOf({ baseline: w.baseline.slice(0, 8), rows: ROWS }) });
  try {
    const line = d.tick();
    assert.match(line, new RegExp(`\\| STARTED #970 on 🟢: tmux train-970, the lock taken, #970 running; Claude access: subscription; plan vs main ${w.head.slice(0, 8)} STALE: 2 planned paths not on main \\(#801 tools/train/\\*\\* moved to rational-trains/train/\\*\\*, #802 utils/redact\\.js deleted since the baseline\\), re-read the brief of #802 before it starts, `));
    assert.ok(fs.existsSync(filesOf(d.c).lock), 'the lock taken: the plan holds nothing');
    const at = (s) => d.calls.findIndex((c) => c.startsWith(s));
    assert.ok(at(`git -C ${w.clone} rev-parse`) < at('SIGNAL --set-state 970 running'), 'checked before the lock and the state');
    // A git call, not the conductor's prompt, which quotes a lane's own `git fetch` as its first act.
    assert.ok(!d.calls.some((c) => c.startsWith(`${d.c.git} `) && / fetch /.test(c)), 'a tick reads the main dispatch.sh fetched, and fetches nothing itself');
    assert.ok(d.started().includes(`checked it against origin/main at ${w.head}, and its start comment on #970 says what went stale; cut the train branch from exactly that commit`), 'the full commit in the prompt');
    assert.equal(d.comments.length, 1, 'one start comment');
    const [n, comment] = d.comments[0];
    assert.equal(n, 970);
    assert.match(comment, /^🚦 \*\*Started by the dispatcher\*\* /);
    assert.ok(comment.includes(`\n\n**The plan, checked against \`origin/main\` = \`${w.head.slice(0, 8)}\`**, which the train branch is cut from: ⚠️ 2 of 7 planned paths are not on main.`), comment);
    assert.match(comment, /\n- \*\*#802: none of its planned paths is on main: its brief is re-read before it starts\.\*\*\n/);
    assert.match(comment, new RegExp(String.raw`\n\n<sub>\`${systemPrefix()}train\/dispatch\.sh\` \(#706\)`), 'the footer stays last');
  } finally {
    d.done();
    w.done();
  }
});

test('#1070 the dry run: fetched first, the same clause, a red train and a draft by number', () => {
  const w = movedWorld();
  try {
    w.write({ 'docs/later.md': 'later\n' });
    const later = w.commit('later', '2026-10-15T12:00:00Z');
    const body = bodyOf({ baseline: w.baseline.slice(0, 8), rows: ROWS });
    const d = dispatcher(w, { body });
    try {
      const line = d.tick({ dry: true });
      assert.match(line, new RegExp(`would start #970: .*; plan vs main ${later.slice(0, 8)} STALE: `), 'compared with the fetched main');
      assert.match(line, /baseline [0-9a-f]{8} 4 commits, 2 d behind/);
      assert.ok(d.calls.includes(`git -C ${w.clone} fetch -q origin main`));
      assert.ok(!d.calls.some((c) => /--set-state| new-session | comment /.test(c)), 'nothing started, nothing posted');
      assert.equal(fs.existsSync(filesOf(d.c).lock), false);
    } finally {
      d.done();
    }

    const draft = bodyOf({ baseline: w.baseline.slice(0, 8), version: '0.5.20', rows: [[1, 901, '`tools/train/signal.mjs`']] }).replace('**State:** ready', '**State:** draft');
    const red = dispatcher(w, { body, signal: [4, '#970 🔴 red: G. Owner\'s go is not ticked\n'], bodies: { 884: draft } });
    try {
      const line = red.tick({ dry: true, train: 884 });
      assert.match(line, new RegExp(`\\| #970's plan vs main ${later.slice(0, 8)} STALE: .*; #884's plan vs main ${later.slice(0, 8)} STALE: 1 planned path not on main \\(#901 tools/train/signal\\.mjs moved to rational-trains/train/signal\\.mjs\\), re-read the brief of #901 before it starts, .*Version 0\\.5\\.20, but next --train is 0\\.5\\.19\\.0$`));
      assert.match(red.tick({ dry: true, train: 885 }), /; #885's plan not checked: the issue could not be read$/);
      assert.ok(!red.calls.some((c) => / comment /.test(c)));
      assert.doesNotMatch(red.tick(), /plan/);
    } finally {
      red.done();
    }
  } finally {
    w.done();
  }
});

test('#1109 a dry run checks the plan of a train whose start is refused early', () => {
  const w = movedWorld();
  const body = bodyOf({ baseline: w.baseline.slice(0, 8), rows: ROWS }).replace('**State:** ready', '**State:** ready\n\n**Developer model:** not a model');
  const refused = dispatcher(w, { body });
  try {
    const line = refused.tick({ dry: true });
    assert.match(line, /not started: #970's Developer model line says "not a model", not allowed/);
    assert.match(line, new RegExp(`; #970's plan vs main ${w.head.slice(0, 8)} STALE: 2 planned paths not on main `), line);
    assert.equal(line.match(/plan vs main/g)?.length, 1, 'checked once');
    assert.doesNotMatch(refused.tick(), /plan vs main/);
  } finally {
    refused.done();
  }
  const open = dispatcher(w, { body: bodyOf({ baseline: w.baseline.slice(0, 8), rows: ROWS }) });
  try {
    const would = open.tick({ dry: true, train: 970 });
    assert.match(would, /would start #970: /);
    assert.equal(would.match(/plan vs main/g)?.length, 1, would);
    open.sessions.add('train-970');
    const line = open.tick({ dry: true, train: 970 });
    assert.match(line, /not started: tmux train-970 is already open/);
    assert.equal(line.match(/#970's plan vs main [0-9a-f]{8} STALE: /g)?.length, 1, line);
  } finally {
    open.done();
    w.done();
  }
});

test('#1070 a plan that cannot be checked holds nothing', () => {
  const w = movedWorld();
  const d = dispatcher(w, { body: bodyOf({ baseline: w.baseline.slice(0, 8), rows: ROWS }), env: { DISPATCH_SOURCE: path.join(w.tmp, 'not-a-checkout') } });
  try {
    fs.mkdirSync(path.join(w.tmp, 'not-a-checkout'));
    const line = d.tick();
    assert.match(line, /\| STARTED #970 on 🟢: tmux train-970, the lock taken, #970 running; Claude access: subscription; plan not checked \(origin\/main could not be read: fatal: not a git repository[^|]*\)$/);
    assert.match(d.comments[0][1], /\n\n\*\*The plan was not checked\*\* against `origin\/main` \(origin\/main could not be read: fatal: not a git repository.*\): the train starts all the same; re-read its touches, baseline and version by hand\.\n\n<sub>/);
    assert.doesNotMatch(d.started(), /#1070/, 'no commit read, no base named');
    const plan = planCheck(d.c, d.run, 970, 'no body worth the name', { now: NOW });
    assert.equal(plan.result, null);
    assert.equal(plan.stale, false);
  } finally {
    d.done();
    w.done();
  }
});

test('#1070 a main that was not fetched is said, and is no base for the branch', () => {
  const w = movedWorld();
  const body = bodyOf({ baseline: w.baseline.slice(0, 8), rows: ROWS });
  const d = dispatcher(w, { body });
  try {
    const note = 'git fetch failed (fatal: unable to access the remote (boom)): ran the code at 1234abcd';
    const line = d.tick({ note });
    assert.match(line, new RegExp(`#970 running; Claude access: subscription; plan vs main ${w.head.slice(0, 8)} STALE: .* \\(the fetch failed \\(fatal: unable to access the remote \\(boom\\)\\), so the local origin/main\\); ${note.replace(/[()]/g, '\\$&')}$`));
    assert.doesNotMatch(d.started(), /#1070/, 'no commit to cut the branch from');
    assert.match(d.comments[0][1], /\n\n\*\*The plan, checked against the local `origin\/main` = `[0-9a-f]{8}`\*\* \(the fetch failed \(fatal: unable to access the remote \(boom\)\), so the local origin\/main: it may be behind, so the train branch is cut from a freshly fetched `origin\/main`, not from it\): ⚠️ 2 of 7 planned paths/);
  } finally {
    d.done();
  }

  w.git(w.clone, 'remote', 'set-url', 'origin', path.join(w.tmp, 'gone.git'));
  const dry = dispatcher(w, { body, signal: [4, "#970 🔴 red: G. the owner's go is not ticked\n"], bodies: { 884: body.replace('**State:** ready', '**State:** draft') } });
  try {
    const line = dry.tick({ dry: true, train: 884 });
    assert.equal(dry.calls.filter((c) => / fetch /.test(c)).length, 1, 'one fetch for two trains');
    assert.match(line, /#970's plan vs main [0-9a-f]{8} STALE: .*\(the fetch failed \(.*\), so the local origin\/main\); #884's plan vs main /);
  } finally {
    dry.done();
    w.done();
  }
});

test('#1070 --dry-run [<train>] on the command line', () => {
  const script = path.join(systemRoot(), 'train/dispatch.mjs');
  for (const args of [['--dry-run', 'x'], ['--dry-run', '970', '884'], ['--status', '970'], ['--tick', '970']]) {
    const r = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: { ...process.env, HOME: os.tmpdir() } });
    assert.equal(r.status, 64, args.join(' '));
    assert.match(r.stderr, /--dry-run \[<train>\]/);
  }
});

test("#1597 the Version line against the product's version file; unset or off, VERSION", () => {
  const w = standIn();
  try {
    w.write({ VERSION: '0.5.18.0\n', 'meta/REL': '0.5.21.0\n', 'docs/x.md': 'x\n' });
    w.baseline = w.commit('the forming');
    w.cloneIt();
    const plan = planOf(bodyOf({ baseline: w.baseline.slice(0, 8), version: '0.5.19', rows: [[1, 901, '`docs/x.md`']] }), 1597);
    const versionOf = (versionFile) => checkPlan(plan, gitRepo({ git: w.run, ...(versionFile === undefined ? {} : { versionFile }) }), { now: NOW }).version;
    const today = { said: '0.5.19', kind: 'train', main: '0.5.18.0', expected: '0.5.19.0', ok: true, why: null };
    assert.deepEqual(versionOf(undefined), today, "this repository's product, the first product: VERSION");
    assert.deepEqual(versionOf(unsetRelease().version), today, 'unset: VERSION');
    assert.deepEqual(versionOf(releaseThrough('RT_PRODUCT_FACTS=off\n').version), today, "off: VERSION, whatever the product's file says");

    const theirs = versionOf(releaseThrough().version);
    assert.deepEqual(theirs, { said: '0.5.19', kind: 'train', main: '0.5.21.0', expected: '0.5.22.0', ok: false, why: null }, "another product's file, meta/REL, is the one read");

    const none = versionOf(null);
    assert.equal(none.ok, null, 'no version file: not checked, never failed');
    assert.match(none.why, /^main's version file could not be read \(the plan check of the \*\*Version:\*\* line takes its version from the product's version file, and RT_VERSION_FILE is none/);
    assert.deepEqual(versionOf('meta/GONE'), { said: '0.5.19', kind: 'train', main: null, expected: null, ok: null, why: 'main has no GONE file' });
  } finally {
    w.done();
  }
});
