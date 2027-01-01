// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { changedComment, checkPlan, commitsOf, gitRepo, makeUpStartComment, names, planComment, planSummary } from '../../train/plan-check.mjs';
import { config, makeUpOnStart as makeUpAtStart, planOf, runner, tick } from '../../train/dispatch.mjs';
import { systemPrefix } from '../../lib/system-root.mjs';
import { releaseFiles } from '../../train/release-files.mjs';
import { OLD_PRODUCT_LABEL } from '../../lib/product.mjs';
import { COMMENTED, issueSaid } from '../../ci/test/fixtures/issue-gh.mjs';

const NOW = new Date('2026-10-25T09:00:00Z');
// The product's version manifest is release bookkeeping, where the fixture's facts name it.
const MANIFEST = releaseFiles().manifest ?? '';
const short = (sha) => sha.slice(0, 8);

/** A throwaway repository on `main`, with commits dated in order so that history reads the same every run. */
function repoWorld() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'changed-1651-'));
  let clock = Date.parse('2026-10-20T08:00:00Z');
  const sh = (...args) => {
    clock += 60_000;
    const at = new Date(clock).toISOString();
    return execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at } }).trim();
  };
  const put = (files) => {
    for (const [name, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), text);
    }
  };
  const commit = (message, files = {}) => {
    put(files);
    sh('add', '-A');
    sh('commit', '-qm', message, '--allow-empty');
    return sh('rev-parse', 'HEAD');
  };
  const git = (args) => {
    const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
    return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error ? r.error.message : null };
  };
  return { dir, sh, put, commit, git, repo: () => gitRepo({ git, ref: 'main', versionFile: 'VERSION' }), done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

function closeOutWorld() {
  const w = repoWorld();
  w.sh('init', '-q', '-b', 'main');
  w.commit('the start', {
    VERSION: '0.5.32.0\n',
    'CHANGELOG.md': '# notes\n',
    [MANIFEST]: '{ "version": "0.5.32" }\n',
    'rational-trains/move/issues.mjs': 'export const strip = (s) => s;\n',
    'rational-trains/lib/settings.mjs': 'export const keys = [];\n',
    'rational-trains/train/old.mjs': 'the old one, words enough to be found again after a move\n',
    'rational-trains/train/gone.mjs': 'the gone one\n',
    'docs/designs/train-dispatcher.md': 'the dispatcher\n',
    'docs/designs/static-analysis.md': 'static analysis\n',
    'docs/designs/other.md': 'another page\n',
  });
  w.sh('checkout', '-q', '-b', 'train/0.5.33');
  w.inBaseline = w.commit('a car of the train before (#1601)', { 'rational-trains/lib/settings.mjs': 'export const keys = ["RT_X"];\n' });
  w.baseline = w.inBaseline;
  w.sh('checkout', '-q', '-b', 'fix/1633-closeout');
  w.fix = w.commit('Close-out #1595 fixes: Codex C1-C5 (#1633)', { 'rational-trains/move/issues.mjs': 'export const strip = (s) => s.replace(/`[^`]*`/g, "");\n' });
  w.sh('checkout', '-q', 'train/0.5.33');
  w.sh('merge', '-q', '--no-ff', '-m', 'Merge pull request #1634 from o/fix/1633-closeout', 'fix/1633-closeout');
  w.commit('v0.5.33.0 release: train #1595', { VERSION: '0.5.33.0\n', 'CHANGELOG.md': '# notes\n\n## 0.5.33\n', 'changelog.d/1633.md': '- fixes\n', [MANIFEST]: '{ "version": "0.5.33" }\n' });
  w.sh('checkout', '-q', 'main');
  w.sh('merge', '-q', '--no-ff', '-m', 'Merge pull request #1648 from o/train/0.5.33', 'train/0.5.33');
  w.sh('mv', 'rational-trains/train/old.mjs', 'rational-trains/train/new.mjs');
  w.commit('old.mjs moves');
  w.sh('rm', '-q', 'rational-trains/train/gone.mjs');
  w.commit('gone.mjs goes');
  w.commit('a dispatcher note', { 'docs/designs/train-dispatcher.md': 'the dispatcher, noted\n' });
  w.commit('Revert "a dispatcher note"', { 'docs/designs/train-dispatcher.md': 'the dispatcher\n' });
  w.squashed = w.commit('Static notes (#77)', { 'docs/designs/static-analysis.md': 'static analysis, noted\n', 'docs/designs/other.md': 'another page, noted\n' });
  w.head = w.squashed;
  return w;
}

const PLAN_ROWS = {
  901: ['rational-trains/move/', 'rational-trains/lib/settings.mjs'],
  902: ['rational-trains/train/old.mjs', 'rational-trains/train/gone.mjs'],
  903: ['VERSION', 'CHANGELOG.md', 'changelog.d/', MANIFEST],
  904: ['docs/designs/static-analysis*', 'docs/designs/train-dispatcher.md'],
};
const planWith = (baseline, touches = PLAN_ROWS) => ({ train: 1700, baseline, version: '0.5.34', touches });

test('#1651 what changed under each car since the baseline, against a stand-in repository', () => {
  const w = closeOutWorld();
  try {
    const r = checkPlan(planWith(short(w.baseline)), w.repo(), { now: NOW, bookkeeping: ['VERSION', MANIFEST, 'CHANGELOG.md'] });
    assert.equal(r.head, w.head);
    assert.equal(r.changedWhy, null);
    assert.deepEqual(r.changed, [
      { car: 901, files: ['rational-trains/move/issues.mjs'], commits: [{ sha: w.fix, subject: 'Close-out #1595 fixes: Codex C1-C5 (#1633)', pr: 1634, files: ['rational-trains/move/issues.mjs'] }] },
      { car: 904, files: ['docs/designs/static-analysis.md'], commits: [{ sha: w.squashed, subject: 'Static notes (#77)', pr: 77, files: ['docs/designs/static-analysis.md'] }] },
    ]);
    assert.deepEqual(
      r.stale.map((s) => [s.car, s.touch, s.kind, s.to]),
      [
        [902, 'rational-trains/train/old.mjs', 'moved', ['rational-trains/train/new.mjs']],
        [902, 'rational-trains/train/gone.mjs', 'deleted', []],
      ],
    );

    const comment = planComment(r);
    const range = `${short(w.baseline)}..${short(w.head)}`;
    assert.ok(comment.includes(`\n\n**What changed on main under 2 cars since the baseline** (\`${range}\`; release bookkeeping left out). The train starts all the same: before the first gate the conductor reads each car's diffs (\`git log -p ${range} --\` and the car's files) against its issue`), comment);
    assert.ok(comment.includes(`\n- #901: \`rational-trains/move/issues.mjs\`, by \`${short(w.fix)}\` Close-out #1595 fixes: Codex C1-C5 (#1633) (PR #1634)\n`), comment);
    assert.ok(comment.endsWith(`\n- #904: \`docs/designs/static-analysis.md\`, by \`${short(w.squashed)}\` Static notes (#77) (PR #77)`), comment);
    assert.doesNotMatch(comment, /#903:|#902: `rational-trains\/train\/new/, 'bookkeeping and a move are no change');

    const summary = planSummary(r);
    assert.match(summary, /, main changed under 2 cars since it \(#901 1 file, #904 1 file\), Version 0\.5\.34 agrees/);
    assert.doesNotMatch(summary, /[;|`]/, 'one clause of the log line');
  } finally {
    w.done();
  }
});

test('#1651 nothing changed, not asked, and no baseline', () => {
  const w = closeOutWorld();
  try {
    const quiet = checkPlan(planWith(short(w.baseline), { 902: ['rational-trains/train/new.mjs'], 903: ['VERSION', 'changelog.d/1633.md'] }), w.repo(), { now: NOW });
    assert.deepEqual([quiet.changed, quiet.changedWhy], [[], null], 'the default bookkeeping: VERSION and a fragment are none');
    assert.equal(changedComment(quiet), null);
    assert.doesNotMatch(planComment(quiet), /\n/, 'a clean plan is still one line');

    const lint = checkPlan(planWith(short(w.baseline)), w.repo(), { now: NOW, changed: false });
    assert.deepEqual([lint.changed, lint.changedWhy], [[], null]);

    const blind = checkPlan(planWith(null), w.repo(), { now: NOW });
    assert.equal(blind.changedWhy, 'no readable baseline to read them from');
    assert.match(planComment(blind), new RegExp(String.raw`\n\n\*\*What changed on main under each car since the baseline was not read\*\* \(no readable baseline to read them from\): the train starts all the same, and before the first gate the conductor reads each car's touched files against main by hand \(\`${systemPrefix()}instructions\/trains\.md\`, "The re-read at the start"\)\.$`));
    assert.doesNotMatch(planSummary(blind), /changed/, 'the summary already says the baseline is missing');

    const { touched, ...old } = w.repo();
    assert.equal(typeof touched, 'function');
    const said = checkPlan(planWith(short(w.baseline)), old, { now: NOW });
    assert.equal(said.changedWhy, 'this repository reads no commits');
    assert.match(planSummary(said), /what changed under the cars not read/);
    const broken = checkPlan(planWith(short(w.baseline)), { ...w.repo(), touched: () => { throw new Error('boom\nmore'); } }, { now: NOW, bookkeeping: [] });
    assert.equal(broken.changedWhy, 'they could not be read (boom)');
    assert.equal(broken.stale.length, 2);
  } finally {
    w.done();
  }
});

test('#1651 a touch names a file, and the commit list', () => {
  assert.ok(names('rational-trains/move/', 'rational-trains/move/issues.mjs'));
  assert.ok(names('move/issues.mjs', 'rational-trains/move/issues.mjs'), 'shorthand at a folder boundary');
  assert.equal(names('ove/issues.mjs', 'rational-trains/move/issues.mjs'), false);
  assert.ok(names('Holdings.js', 'apps/web/src/pages/Holdings.js'));
  assert.equal(names('Holdings.js', 'apps/web/src/pages/MyHoldings.js'), false);
  assert.ok(names('docs/designs/static-analysis*', 'docs/designs/static-analysis.md'));
  assert.equal(names('docs/designs/static-analysis*', 'docs/designs/train-dispatcher.md'), false);
  assert.ok(names('pages/property/**', 'apps/web/src/pages/property/a/b.js'));
  assert.ok(names('rational-trains/quality/views/*.sql', 'rational-trains/quality/views/v_cars.sql'));
  assert.equal(names('rational-trains/quality/views/*.sql', 'rational-trains/quality/views/v_cars.md'), false);
  assert.ok(names('apps/**/x.js', 'apps/x.js'), '`**/` is any depth, none included');
  assert.ok(names('pages/[id].js', 'apps/web/pages/[id].js'));
  assert.equal(names('pages/[id].js', 'apps/web/pages/other.js'), false, 'a `[` is a letter, never a cut');
  assert.equal(names('*.md', 'docs/x.md'), false, 'a glob that names no folder names nothing to check');
  assert.equal(names('', 'docs/x.md'), false);

  const text = '\x1eaaaa\x1fone; file | x\0\na.txt\0\x1ebbbb\x1ftwo files\0\na.txt\0b.txt\0';
  assert.deepEqual(commitsOf(text), [
    { sha: 'aaaa', subject: 'one; file | x', files: ['a.txt'] },
    { sha: 'bbbb', subject: 'two files', files: ['a.txt', 'b.txt'] },
  ]);
  assert.deepEqual(commitsOf(''), []);
});

const RED = {
  train: 1700,
  ready: false,
  errors: 2,
  warnings: 1,
  read: 'c0ffee00c0ffee00',
  sections: [
    { name: 'The train', items: [{ level: 'ok', text: '**Kind:** standard' }] },
    { name: 'The cars', items: [{ level: 'error', text: '#901: no **Developer effort:** line' }, { level: 'warn', text: '#902: a warning' }, { level: 'error', text: '#904: no side label' }] },
  ],
};

test('#1651 the make-up paragraph of the start comment', () => {
  assert.equal(makeUpStartComment({ ...RED, ready: true, errors: 0 }, 1700), '**The make-up, read again at the start** (`plan-lint.mjs`, #1422, against `origin/main` = `c0ffee00`): ✅ ready, 1 warning.');
  assert.equal(
    makeUpStartComment(RED, 1700),
    [
      `**The make-up, read again at the start** (\`plan-lint.mjs\`, #1422, against \`origin/main\` = \`c0ffee00\`): ❌ not ready: 2 items. The train starts all the same; the conductor resolves each before the first gate, on the car's issue or in the plan table, and runs \`node ${systemPrefix()}train/plan-lint.mjs --train 1700\` again.`,
      '- ❌ #901: no **Developer effort:** line',
      '- ❌ #904: no side label',
    ].join('\n'),
  );
  const many = { ...RED, errors: 12, sections: [{ name: 'The cars', items: Array.from({ length: 12 }, (_, i) => ({ level: 'error', text: `#${900 + i}: x` })) }] };
  assert.match(makeUpStartComment(many, 1700), new RegExp(String.raw`\n- ❌ #909: x\n- and 2 more: \`node ${systemPrefix()}train\/plan-lint\.mjs --train 1700\` lists them$`));
  assert.equal(makeUpStartComment(null, 1700, 'gh api graphql: rate limited'), `**The make-up was not read again at the start** (gh api graphql: rate limited): the train starts all the same, and the conductor runs \`node ${systemPrefix()}train/plan-lint.mjs --train 1700\` before the first gate.`);
});

const configFor = (home, source, more = {}) => config({ HOME: home, DISPATCH_CHECKOUT: '/repo/primary', DISPATCH_SOURCE: source, DISPATCH_SIGNAL: 'SIGNAL', DISPATCH_GH: 'GH', DISPATCH_TMUX: 'TMUX', DISPATCH_CLAUDE: '/x/claude', DISPATCH_START_CHECK_MS: '0', ...more });
const isLint = (cmd, args) => cmd === process.execPath && String(args[0]).endsWith('/plan-lint.mjs');

test('#1651 the make-up read again at the start', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'makeup-1651-'));
  try {
    const c = configFor(home, home);
    const calls = [];
    let verdict = { status: 1, stdout: `${JSON.stringify(RED)}\n` };
    const run = (cmd, args) => {
      calls.push({ cmd: isLint(cmd, args) ? 'LINT' : cmd, args: isLint(cmd, args) ? args.slice(1) : args, facts: isLint(cmd, args) ? JSON.parse(fs.readFileSync(args[2], 'utf8')) : null });
      if (cmd === 'GH' && args[0] === 'issue' && args[1] === 'view') return { status: 0, stdout: `${JSON.stringify({ labels: [OLD_PRODUCT_LABEL, 'P2'].map((name) => ({ name })), url: 'https://github.com/o/r/issues/1700' })}\n`, stderr: '' };
      if (isLint(cmd, args)) return { stderr: '', ...verdict };
      return { status: 1, stdout: '', stderr: `unexpected ${cmd}` };
    };
    const read = (n, { gh, repo }) => ({ train: n, from: repo.name, labelsBefore: typeof gh });
    const repo = { name: 'stand-in', fetched: null };

    const red = makeUpAtStart(c, run, 1700, { repo, read });
    assert.equal(red.result.ready, false);
    assert.equal(red.comment, makeUpStartComment(RED, 1700));
    const lint = calls.find((x) => x.cmd === 'LINT');
    assert.deepEqual([lint.args[0], lint.args[2]], ['--stand-in', '--json']);
    assert.deepEqual(lint.facts, { train: 1700, from: 'stand-in', labelsBefore: 'function', labels: [OLD_PRODUCT_LABEL, 'P2'] });
    assert.equal(fs.existsSync(lint.args[1]), false, 'the facts file is removed after');

    verdict = { status: 2, stdout: '{"train":1700,"ready":false,"unreadable":true,"line":"make-up unreadable: no such train"}\n' };
    assert.match(makeUpAtStart(c, run, 1700, { repo, read }).comment, /^\*\*The make-up was not read again at the start\*\* \(make-up unreadable: no such train\)/);
    verdict = { status: 0, stdout: 'not json\n' };
    assert.match(makeUpAtStart(c, run, 1700, { repo, read }).comment, /not read again at the start\*\* \(plan-lint\.mjs gave no verdict \(not json\)\)/);
    assert.match(makeUpAtStart(c, run, 1700, { repo: { fetched: 'the fetch failed (boom), so the local origin/main' }, read }).comment, /\(main was not freshly fetched: the fetch failed \(boom\), so the local origin\/main\)/);
    assert.match(makeUpAtStart(c, run, 1700, { repo, read: () => { throw new Error('gh api graphql: rate limited'); } }).comment, /\(gh api graphql: rate limited\)/);

    const facts = () => ({ train: 1700, title: 't', head: { kind: 'standard', version: '0.5.34', state: 'ready' }, whatsNew: null, lanes: null, milestone: null, plan: { ...planWith(null, {}), order: [], depends: {}, cells: {}, noTouchesCell: [] }, subIssues: [], cars: {}, outside: {}, vehicles: [], prs: [], checksOff: [], check: { head: 'c0ffee00c0ffee00', stale: [], unplaced: [] }, files: [] });
    const both = (cmd, args, opts) => (cmd === 'GH' ? run(cmd, args, opts) : runner(cmd, args, opts));
    const read2 = makeUpAtStart(c, both, 1700, { repo, read: facts });
    assert.equal(typeof read2.result?.ready, 'boolean', read2.comment);
    assert.match(read2.comment, /^\*\*The make-up, read again at the start\*\* \(`plan-lint\.mjs`, #1422, against `origin\/main` = `c0ffee00`\): /);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('#1651 a tick starts the train and its comment says what changed under each car', () => {
  const w = closeOutWorld();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tick-1651-'));
  try {
    const rows = Object.entries(PLAN_ROWS).map(([car, touches], i) => `| ${i + 1} | #${car}: a car | — | ${touches.map((t) => `\`${t}\``).join(', ')} | high | ⏳ |`);
    const body = [`Baseline: \`origin/main\` = \`${short(w.baseline)}\` (**v0.5.32.0**).`, '', '**Kind:** standard', '', '**Version:** 0.5.34.', '', '**State:** ready', '', '| # | car | depends on | touches | developer effort | status |', '|---|---|---|---|---|---|', ...rows, ''].join('\n');
    assert.deepEqual(planOf(body).touches[901], PLAN_ROWS[901]);
    const c = configFor(home, w.dir);
    const comments = [];
    const sessions = new Set();
    let state = 'ready';
    const run = (cmd, args, opts = {}) => {
      const ok = (stdout = '') => ({ status: 0, stdout, stderr: '', error: null });
      if (cmd === 'SIGNAL') return args[0] === '--set-state' ? ((state = args[2]), ok()) : ok('#1700 🟢 green: Changed Cars 0.5.34 may start (all conditions hold)\n');
      if (cmd === 'GH' && args[1] === 'view' && args.includes('body,url')) return ok(issueSaid(body.replace('**State:** ready', `**State:** ${state}`)));
      if (cmd === 'GH' && args[1] === 'view') return ok(JSON.stringify({ title: '', body, milestone: null, url: 'u' }));
      if (cmd === 'GH' && args[1] === 'comment') return comments.push(opts.input), ok(COMMENTED);
      if (cmd === 'TMUX' && args.includes('has-session')) return { status: sessions.has(args.at(-1).replace(/^=/, '')) ? 0 : 1, stdout: '', stderr: 'no server running', error: null };
      if (cmd === 'TMUX' && args.includes('new-session')) return sessions.add(args[args.indexOf('-s') + 1]), ok();
      if (cmd === 'TMUX') return { status: 1, stdout: '', stderr: 'no server running', error: null };
      return { status: 1, stdout: '', stderr: `no stand-in for ${cmd} ${args.slice(0, 2).join(' ')}`, error: null };
    };
    const line = tick({ c, run, notify: () => true, sleep: () => {}, now: NOW, repo: () => w.repo() });
    assert.match(line, /STARTED #1700 on 🟢: tmux train-1700, the lock taken, #1700 running; Claude access: subscription; plan vs main [0-9a-f]{8} STALE: .*, main changed under 2 cars since it \(#901 1 file, #904 1 file\), /);
    assert.equal(comments.length, 1, 'one start comment');
    const [comment] = comments;
    assert.ok(comment.includes(`\n- #901: \`rational-trains/move/issues.mjs\`, by \`${short(w.fix)}\` Close-out #1595 fixes: Codex C1-C5 (#1633) (PR #1634)`), comment);
    assert.match(comment, new RegExp(String.raw`\n\n\*\*The make-up was not read again at the start\*\* \(gh api graphql: no stand-in for GH api graphql\): the train starts all the same, and the conductor runs \`node ${systemPrefix()}train\/plan-lint\.mjs --train 1700\` before the first gate\.\n\n<sub>\`${systemPrefix()}train\/dispatch\.sh\` \(#706\)`));
    assert.ok(comment.indexOf('**What changed on main under 2 cars') < comment.indexOf('**The make-up'), 'the plan, then the make-up');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    w.done();
  }
});
