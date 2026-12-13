import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { evidenceOf } from '../../train/command-result.mjs';
import { checkReviews } from '../../train/queue-reviews.mjs';
import { backgroundOf, boarded, branchName, diffRefusal, fixesOf, handBackArgs, installIn, laneFile, main, primaryPrint, putHandBack, reviewCommands, reviewDue, stillOut } from '../../train/lane-exec.mjs';

const CAR = 1747;
const PR = 99747;
const BASE = 'origin/train/0.7.43';
const BODY = '**Developer effort:** high\n\nThe car.\n\n## Done when\n\n- [ ] [1747-aaaaaa] a thing';
const FRAGMENT = { 'changelog.d/1747.md': '**Change:** feature\n\n- the loop\n', 'lib/x.mjs': 'export const x = 1;\n' };
const AUTHOR = { id: 'command:test-1747', host: 'command', session: 'test-1747', agent: null, role: 'developer' };
const VERIFIER = { id: 'claude-code:verifier', host: 'claude-code', session: 'verifier', agent: null };
const STAND_IN = `import fs from 'node:fs';
import path from 'node:path';
const [turnFile, answer] = process.argv.slice(2);
const input = JSON.parse(fs.readFileSync(turnFile, 'utf8'));
const plan = JSON.parse(fs.readFileSync(process.env.RT_STANDIN_PLAN, 'utf8'));
const step = plan[String(input.turn)] ?? plan.default;
fs.readFileSync(0, 'utf8');
for (const [file, text] of Object.entries(step.files ?? {})) {
  const at = path.resolve(file);
  if (text === null) fs.rmSync(at, { force: true });
  else { fs.mkdirSync(path.dirname(at), { recursive: true }); fs.writeFileSync(at, text); }
}
fs.writeFileSync(turnFile.replace(/json$/, 'seen'), JSON.stringify({ input, env: process.env }));
const said = { status: 'done', commit: 'feat(#1747): turn ' + input.turn, summary: 'the change', fixed: input.fix.map((f) => f.id), refused: [], block: null, ...step.answer };
fs.writeFileSync(answer, '\`\`\`json\\n' + JSON.stringify(said) + '\\n\`\`\`\\n');
`;

const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const sonnet = (head, findings = []) => ({ head, sonnet: { ran: true, gate: 'PASS' }, findings, known: [], authors: [AUTHOR] });
const finding = (id, severity, verdict = 'real', o = {}) => ({ id, model: 'Sonnet', kind: 'kept', severity, title: `finding ${id}`, where: 'lib/x.mjs:1', verdict, note: verdict === 'pending' ? '' : 'lib/x.mjs:1 says so', key: `F${id}`, ...(verdict === 'pending' ? {} : { by: VERIFIER }), ...o });

/** A primary checkout with its origin and train branch, the stand-in forge, and every driver step a stand-in but git's. */
function setup({ plan, suites = [], reviews = {}, holds, body = BODY, more = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1747-'));
  const [origin, repo, worktree] = ['origin.git', 'primary', 'rt-wt-1747'].map((d) => path.join(dir, d));
  execFileSync('git', ['init', '-q', '--bare', origin]);
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  for (const [k, v] of [['user.name', 'Test'], ['user.email', 't@example.com'], ['commit.gpgsign', 'false']]) git(repo, 'config', k, v);
  fs.mkdirSync(path.join(repo, '.claude-plugin'));
  fs.writeFileSync(path.join(repo, '.claude-plugin', 'plugin.json'), '{ "name": "x", "version": "0.7.42" }\n');
  for (const [f, text] of [['.gitignore', 'node_modules/\n'], ['VERSION', '0.7.42\n'], ['CHANGELOG.md', '# Changelog\n'], ['README.md', 'x\n']]) fs.writeFileSync(path.join(repo, f), text);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'start');
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'push', '-q', 'origin', 'main', 'main:train/0.7.43');
  git(repo, 'fetch', '-q', 'origin');
  fs.mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.git', 'hooks', 'pre-push'), `#!/bin/sh\ntouch "${path.join(dir, 'hook-ran')}"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'stand-in.mjs'), STAND_IN);
  fs.writeFileSync(path.join(dir, 'plan.json'), JSON.stringify(plan));

  const calls = { forge: [], authors: [], suites: 0, reviews: [], reports: 0, verifies: [], holds: [], handBacks: [] };
  let rounds = [];
  const head = () => git(worktree, 'rev-parse', 'HEAD');
  const steps = {
    install: () => {},
    author: (car, execution, model) => calls.authors.push([car, execution, model]),
    doneIds: async () => null,
    suite: async ({ log }) => {
      const ok = suites[calls.suites++] ?? true;
      const tail = ok ? 'pass' : `not ok 1 - lib/x.test.mjs (${path.basename(log)})`;
      return { ok, tail, evidence: ok ? null : evidenceOf({ exit: 1, seconds: 3, output: tail }) };
    },
    review: async (o) => {
      calls.reviews.push({ round: o.round, effort: o.effort, commands: reviewCommands(o).map(([rel]) => path.basename(rel)) });
      rounds = [...rounds, sonnet(head(), (reviews[o.round] ?? []).map((f) => ({ ...f })))];
    },
    report: async () => void calls.reports++,
    verify: async ({ model }) => {
      calls.verifies.push(model);
      rounds = rounds.map((r) => ({ ...r, findings: r.findings.map((f) => (f.verdict === 'unjudged' ? { ...f, verdict: 'real', note: 'lib/x.mjs:1 says so', by: VERIFIER } : f)) }));
    },
    rounds: () => rounds,
    holds: async (o) => {
      calls.holds.push(o);
      return (holds ?? ((x) => checkReviews({ ...x, load: async () => ({ rounds, file: path.join(dir, 'rounds.json') }), evidence: async () => null })))(o);
    },
    handBack: (args) => {
      calls.handBacks.push(args);
      return `car-result: #${CAR} handed back`;
    },
    gh: (args) => {
      calls.forge.push(args);
      return args[1] === 'list' ? (calls.forge.some((a) => a[1] === 'create') ? JSON.stringify([{ number: PR }]) : '[]') : `https://github.com/o/r/pull/${PR}\n`;
    },
    ...more,
  };
  const env = { ...process.env, RT_STANDIN_PLAN: path.join(dir, 'plan.json'), GH_TOKEN: 'never-passed', OPENAI_API_KEY: 'sk-never-passed', RT_CAR_TOKEN_FILE: '/never/passed' };
  const run = async (extra = []) => {
    const printed = [];
    const argv = ['--car', String(CAR), '--train', '1751', '--base', BASE, '--executor', 'command', '--command', path.join(dir, 'stand-in.mjs'), '--worktree', worktree, '--execution', 'command:test-1747', '--verifier-model', 'claude-opus-5-5', ...extra];
    const code = await main(argv, { env, repo, steps, issue: () => ({ title: 'Lane exec runs a car to Ready', body, text: `fenced\n${body}`, labels: ['rational-trains'] }), out: (s) => printed.push(s), write: async () => ({ ok: true }), rates: {} });
    return { code, result: JSON.parse(printed.join('')) };
  };
  const seen = (n) => JSON.parse(fs.readFileSync(laneFile(worktree, n, 'seen'), 'utf8'));
  return { dir, origin, repo, worktree, run, calls, seen, head, rounds: () => rounds };
}

// protects: [1747-dca285] a car whose driver starts off the train branch, records no developer, or stops short of Ready
test('[1747-dca285] lane-exec.mjs --car makes the worktree from the train branch, records the identity and runs turns until the car is ready', async () => {
  const s = setup({ plan: { default: { files: FRAGMENT } } });
  const { code, result } = await s.run();
  assert.equal(code, 0);
  assert.deepEqual({ ...result, head: null }, { status: 'ready', block: null, execution: 'command:test-1747', pr: PR, head: null, turns: [1], handBack: `car-result: #${CAR} handed back` });
  assert.equal(git(s.worktree, 'branch', '--show-current'), branchName(CAR, 'Lane exec runs a car to Ready'));
  assert.equal(branchName(CAR, 'Lane exec runs a car to Ready'), 'feat/1747-lane-exec-runs-a-car');
  assert.equal(git(s.worktree, 'rev-parse', 'HEAD^'), git(s.repo, 'rev-parse', BASE), 'the car starts from the train branch');
  assert.deepEqual(s.calls.authors, [[CAR, 'command:test-1747', null]]);
  assert.deepEqual(s.calls.reviews.map((r) => [r.round, r.effort, r.commands]), [[1, 'high', ['claude-pr.mjs', 'codex-pr.mjs']]]);
  assert.deepEqual(s.calls.verifies, ['claude-opus-5-5'], "the verifier's model, never the executor's session");
  assert.deepEqual(s.calls.handBacks, [[...handBackArgs({ car: CAR, pr: PR, status: 'ready' }), '--head', s.head(), '--branch', 'feat/1747-lane-exec-runs-a-car']], "the car's head and branch, never the driver checkout's");
  assert.deepEqual(handBackArgs({ car: 1, pr: 2, status: 'blocked', block: 'why', refused: ['gh auth token'] }), ['--car', '1', '--pr', '2', '--status', 'blocked', '--block', 'why', '--refused', 'gh auth token']);

  const again = await s.run(['--turns', '1']);
  assert.equal(again.result.status, 'blocked', 'the worktree already on the car\'s branch is kept, and the turns are bounded');
  assert.match(again.result.block, /refused|not Ready in 1 turns/);
  const other = setup({ plan: { default: { files: FRAGMENT } } });
  fs.mkdirSync(other.worktree);
  const stray = await other.run();
  assert.deepEqual([stray.code, stray.result.pr, stray.result.handBack], [2, null, null]);
  assert.match(stray.result.block, /^the worktree was not made: .* not on feat\/1747-/);
});

// protects: [1747-18736b] a car that carries a release file, writes outside its worktree or lacks its fragment, pushed anyway or retried forever
test('[1747-18736b] the diff checks refuse a release file, a change outside the worktree and a missing fragment: one more turn with the reason, then a block', async () => {
  const fixed = setup({ plan: { 1: { files: { ...FRAGMENT, VERSION: '0.7.43\n' } }, 2: { files: { VERSION: '0.7.42\n' } } } });
  const ok = await fixed.run();
  assert.deepEqual([ok.code, ok.result.status, ok.result.turns], [0, 'ready', [1, 2]]);
  assert.match(fixed.seen(2).input.failed.check, /^the change carries a release file \(VERSION\)/);
  assert.equal(git(fixed.worktree, 'log', '--format=%s', `${BASE}..HEAD`), 'feat(#1747): turn 2', 'a refused turn is never committed alone');

  const never = setup({ plan: { default: { files: { 'lib/x.mjs': 'export const x = 2;\n' } } } });
  const blocked = await never.run();
  assert.deepEqual([blocked.code, blocked.result.status, blocked.result.pr, blocked.result.handBack, blocked.result.turns], [2, 'blocked', null, null, [1, 2]]);
  assert.match(blocked.result.block, /^a check refused the change twice: a system car .* brings its note as changelog\.d\/1747\.md, and this one does not/);
  assert.equal(git(never.origin, 'branch', '--list', 'feat/*'), '', 'nothing is pushed');
  assert.deepEqual(never.calls.forge.map((a) => [a[1], a[a.indexOf('--state') + 1]]), [['list', 'open'], ['list', 'all']], "the start's look for the branch's open PR, the loop counter's for its newest (#2157), and no PR made");

  const s = setup({ plan: {} });
  git(s.repo, 'worktree', 'add', '-q', '-b', 'feat/1747-x', s.worktree, BASE);
  const write = (f, text) => {
    fs.mkdirSync(path.dirname(path.join(s.worktree, f)), { recursive: true });
    fs.writeFileSync(path.join(s.worktree, f), text);
  };
  const clean = primaryPrint(s.repo);
  const check = (before = { head: `feat/1747-x ${s.head()}`, primary: clean }) => diffRefusal({ worktree: s.worktree, repo: s.repo, before, base: BASE, car: CAR, labels: ['rational-trains'], release: { list: ['VERSION', '.claude-plugin/plugin.json', 'CHANGELOG.md'], manifest: '.claude-plugin/plugin.json' } });
  assert.equal(check(), 'the turn changed no file');
  write('changelog.d/1747.md', '- no kind\n');
  assert.match(check(), /changelog\.d\/1747\.md opens with no kind/);
  write('changelog.d/1747.md', FRAGMENT['changelog.d/1747.md']);
  assert.equal(check(), null);
  write('.claude-plugin/plugin.json', '{ "name": "x", "version": "0.7.43" }\n');
  assert.match(check(), /release file \(\.claude-plugin\/plugin\.json \(its version\)\)/);
  write('.claude-plugin/plugin.json', '{ "name": "x", "version": "0.7.42" }\n');
  fs.symlinkSync('../primary/README.md', path.join(s.worktree, 'out.md'));
  assert.match(check(), /a link in the change leads outside the worktree: out\.md/);
  fs.rmSync(path.join(s.worktree, 'out.md'));
  fs.symlinkSync('.', path.join(s.worktree, 'self'));
  fs.symlinkSync('../self/../../primary/README.md', path.join(s.worktree, 'changelog.d', 'sneak.md'));
  assert.match(check(), /leads outside the worktree: .*changelog\.d\/sneak\.md/, 'where a link leads is the filesystem\'s, never a path string\'s');
  fs.unlinkSync(path.join(s.worktree, 'self'));
  fs.rmSync(path.join(s.worktree, 'changelog.d', 'sneak.md'));
  git(s.worktree, 'switch', '-q', '-c', 'feat/1747-elsewhere');
  assert.match(check({ head: `feat/1747-x ${s.head()}`, primary: clean }), /^the turn moved the branch or its HEAD/);
  git(s.worktree, 'switch', '-q', 'feat/1747-x');
  fs.writeFileSync(path.join(s.repo, 'stray.txt'), 'x');
  assert.match(check(), /the turn changed the primary checkout .*, outside the worktree/);
  const before = { head: `feat/1747-x ${s.head()}`, primary: primaryPrint(s.repo) };
  git(s.worktree, 'commit', '-q', '-m', 'the executor commits');
  assert.match(check(before), /^the turn moved the branch or its HEAD \(now feat\/1747-x [0-9a-f]{40}\): the driver alone commits/);

  installIn(s.worktree, { ...process.env, GH_TOKEN: 'never-passed' }, 'env > installed.txt');
  assert.ok(!fs.readFileSync(path.join(s.worktree, 'installed.txt'), 'utf8').includes('GH_TOKEN'), "the install, which runs the tree's own scripts, holds no token");
});

// protects: [1747-e5b484] an executor that commits, pushes or opens a PR, a hook of its tree run under the driver's login, or a token in its environment
test('[1747-e5b484] the driver, never the executor, commits, pushes and opens the PR, and the executor\'s environment holds no token', async () => {
  const s = setup({ plan: { default: { files: FRAGMENT, answer: { commit: 'feat(#1747): the loop', summary: 'it drives' } } } });
  const { code, result } = await s.run();
  assert.equal(code, 0, result.block);
  const branch = git(s.worktree, 'branch', '--show-current');
  assert.equal(git(s.origin, 'rev-parse', branch), s.head(), 'pushed by the driver');
  assert.equal(git(s.worktree, 'log', '-1', '--format=%B'), 'feat(#1747): the loop\n\nit drives');
  assert.deepEqual(s.calls.forge.map((a) => a.slice(0, 2)), [['pr', 'list'], ['pr', 'list'], ['pr', 'list'], ['pr', 'create']]);
  const create = s.calls.forge[3];
  assert.deepEqual([create[create.indexOf('--base') + 1], create[create.indexOf('--head') + 1], create[create.indexOf('--title') + 1]], ['train/0.7.43', branch, 'Lane exec runs a car to Ready (#1747)']);
  assert.ok(!fs.existsSync(path.join(s.dir, 'hook-ran')), 'no hook runs under the driver');
  const { env } = s.seen(1);
  assert.equal(env.RT_EXECUTION, 'command:test-1747');
  for (const name of ['GH_TOKEN', 'OPENAI_API_KEY', 'RT_CAR_TOKEN_FILE']) assert.ok(!(name in env), `${name} never reaches the executor`);
  assert.ok(!git(s.worktree, 'ls-files').includes('node_modules'), "the turn's own files are never committed");
});

// protects: [1747-d201e6] a failed suite or a verified real finding that never reaches the next turn, a pending verdict let through, or a clean car never handed back ready
test('[1747-d201e6] a failed suite or a verified real finding becomes the next turn\'s failed or fix, and a clean round ends with car-result.mjs --status ready', async () => {
  const s = setup({ plan: { default: { files: FRAGMENT }, 2: { files: { 'lib/x.mjs': 'export const x = 2;\n' } }, 3: { files: { 'lib/x.mjs': 'export const x = 3;\n' } } }, suites: [false], reviews: { 1: [finding('S1', 'P2', 'unjudged')] } });
  const { code, result } = await s.run();
  assert.deepEqual([code, result.status, result.turns], [0, 'ready', [1, 2, 3]]);
  assert.match(s.seen(2).input.failed.suite, /^exit 1 after 3 s\nnot ok 1 - lib\/x\.test\.mjs \(turn-1\.suite\.log\)/);
  assert.deepEqual(s.seen(2).input.fix, []);
  assert.deepEqual(s.seen(3).input.fix, [{ id: 'R1S1', severity: 'P2', where: 'lib/x.mjs:1', title: 'finding S1', text: '', verdict: 'real', note: 'lib/x.mjs:1 says so' }]);
  assert.deepEqual(s.seen(3).input.failed, {});
  assert.deepEqual(s.calls.reviews.map((r) => [r.round, r.commands]), [[1, ['claude-pr.mjs', 'codex-pr.mjs']], [2, ['claude-pr.mjs']]], 'round 2 reviews the fix, Sonnet alone');
  assert.deepEqual(s.calls.handBacks, [['--car', String(CAR), '--pr', String(PR), '--status', 'ready', '--head', s.head(), '--branch', 'feat/1747-lane-exec-runs-a-car']]);
  const held = s.calls.holds[0];
  assert.deepEqual([held.pr, held.head, held.base, held.changed], [PR, s.head(), git(s.repo, 'rev-parse', BASE), ['changelog.d/1747.md', 'lib/x.mjs']]);

  const pending = setup({ plan: { default: { files: FRAGMENT } }, reviews: { 1: [finding('S1', 'P1', 'pending')] } });
  const stop = await pending.run();
  assert.deepEqual([stop.code, stop.result.status], [2, 'blocked']);
  assert.match(stop.result.block, /^the reviews of PR #99747 do not let it merge: a finding waits for its verdict: R1S1/);
  assert.deepEqual(pending.calls.handBacks[0].slice(0, 7), ['--car', String(CAR), '--pr', String(PR), '--status', 'blocked', '--block']);

  const h1 = 'a'.repeat(40);
  const h2 = 'b'.repeat(40);
  const last = [sonnet(h1, [finding('S1', 'P2')]), sonnet(h2, [finding('S1', 'P1', 'real', { key: 'Fnew' })])];
  assert.deepEqual([reviewDue({ rounds: [], head: h1, lastRound: 2 }), reviewDue({ rounds: last.slice(0, 1), head: h2, lastRound: 2 }), reviewDue({ rounds: last, head: 'c'.repeat(40), lastRound: 2 })], [1, 2, 0], 'no round 3 on a two-round car');
  assert.deepEqual(fixesOf({ rounds: last, head: 'c'.repeat(40), lastRound: 2 }).map((f) => f.id), ['R2S1'], "the last round's P1, until a verifier finds it fixed at the head");
  const verified = [last[0], { ...last[1], findings: [{ ...last[1].findings[0], fixed: { head: 'c'.repeat(40), by: VERIFIER } }] }];
  assert.deepEqual(fixesOf({ rounds: verified, head: 'c'.repeat(40), lastRound: 2 }), []);
  assert.deepEqual(reviewCommands({ pr: 1, round: 1, reviewers: ['sonnet', 'codex', 'gemini'], effort: null }).map((c) => c.slice(0, 2)), [['cloud-reviewer/claude-pr.mjs', '--pr'], ['cloud-reviewer/codex-pr.mjs', '--pr'], ['cloud-reviewer/gemini-agy.mjs', '--pr']]);
});

// protects: #1795 X2, a car that starts on a refused line, with no verifier, in a stray worktree or past a locked test's block
test("boarded's early returns: a refused line, no verifier's model, a worktree that cannot be made and a locked test's block each stop the car before turn 1", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1795-'));
  const said = (body) => ({ title: 'A car', body, text: body, labels: ['rational-trains'] });
  const a = { car: '1796', train: '1751', base: BASE, executor: 'command', command: path.join(dir, 'x.mjs'), worktree: path.join(dir, 'wt'), 'verifier-model': 'claude-opus-5-5' };
  const made = [];
  const steps = { worktree: (o) => made.push(o.branch), install: () => {}, author: () => {}, lockedTest: async () => ({ files: [], block: 'the locked test did not start: refused' }) };
  const board = (body, o = {}) => boarded(o.a ?? a, { said: said(body), execution: 'command:t', billing: 'none', env: {}, repo: dir, steps: { ...steps, ...o.steps }, inherited: 'inherited' in o ? o.inherited : {} });
  assert.match(await board('**Reviewers:** nobody'), /^#1796's \*\*Reviewers:\*\* line says `nobody`, which is not allowed/);
  assert.match(await board('x', { a: { ...a, 'verifier-model': undefined }, inherited: null }), /^no verifier's model: give --verifier-model/);
  assert.deepEqual(made, [], 'neither makes a worktree');
  const stray = await board('x', { steps: { worktree: () => { throw new Error('wt is there on main\nmore'); } } });
  assert.equal(stray, 'the worktree was not made: wt is there on main');
  assert.equal(await board('**Bug fix:** yes'), 'the locked test did not start: refused', 'an even car is in the locked arm');
  const free = await board('x', { a: { ...a, 'verifier-model': undefined }, inherited: { developerModel: 'claude-opus-5-5', reviewers: ['sonnet'] } });
  assert.deepEqual(typeof free === 'string' ? free : free.review, { reviewers: ['sonnet'], effort: null, lastRound: 2, model: 'claude-opus-5-5' }, "the developers' model verifies where no --verifier-model is given");
});

// protects: #1795 L3, a Gemini review started in round 1 that no one waits for and the hand-back never names
test('a round-1 reviewer started in the background and still out at the hand-back is handed back as --running', async () => {
  const asked = [];
  const out = (still) => (pr, key) => (asked.push([pr, key]), still);
  const body = `${BODY}\n\n**Reviewers:** sonnet, codex, gemini`;
  const s = setup({ plan: { default: { files: FRAGMENT } }, body, more: { stillOut: out(true) } });
  const { code } = await s.run();
  assert.equal(code, 0);
  assert.deepEqual(s.calls.reviews.map((r) => r.commands), [['claude-pr.mjs', 'codex-pr.mjs', 'gemini-agy.mjs']]);
  assert.deepEqual(s.calls.handBacks[0].slice(-6), ['--running', 'gemini', '--head', s.head(), '--branch', 'feat/1747-lane-exec-runs-a-car']);
  assert.deepEqual(asked, [[PR, 'gemini']]);
  const landed = setup({ plan: { default: { files: FRAGMENT } }, body, more: { stillOut: out(false) } });
  await landed.run();
  assert.ok(!landed.calls.handBacks[0].includes('--running'), 'a review that landed is not running');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1795-'));
  const now = Date.parse('2026-11-28T12:00:00Z');
  const mark = (o) => fs.writeFileSync(path.join(dir, 'gemini-7.start.json'), JSON.stringify({ execution: 'e', head: 'a'.repeat(40), started: '2026-11-28T11:40:00Z', ...o }));
  assert.equal(stillOut(dir, 7, 'gemini', now), false, 'no marker: never started');
  mark();
  assert.equal(stillOut(dir, 7, 'gemini', now), true);
  mark({ ended: 'verdict' });
  assert.equal(stillOut(dir, 7, 'gemini', now), false);
  mark({ started: '2026-11-28T11:24:00Z' });
  assert.equal(stillOut(dir, 7, 'gemini', now), false, "a marker past the job's 30 minutes and five more no longer counts (#860)");
  assert.deepEqual([backgroundOf({ round: 2, reviewers: ['gemini'] }), backgroundOf({ round: 1, reviewers: ['sonnet'] })], [[], []]);
});

// protects: #1795 C3, a car blocked before its first commit handed back with "branch sha" as its head, and car-result's refusal lost
test('a car with --pr that blocks before its first commit hands back the branch\'s own commit, and a failed hand-back is said on stderr with its exit', async () => {
  const s = setup({ plan: { default: { answer: { status: 'blocked', block: 'the issue cannot be read' } } } });
  const { code, result } = await s.run(['--pr', String(PR)]);
  const base = git(s.repo, 'rev-parse', BASE);
  assert.deepEqual([code, result.status, result.block, result.pr, result.head], [2, 'blocked', 'the issue cannot be read', PR, base]);
  const args = s.calls.handBacks[0];
  assert.equal(args[args.indexOf('--head') + 1], base);

  const said = [];
  const err = (line) => said.push(line);
  const refused = putHandBack(['--car', '1', '--pr', '2', '--status', 'blocked', '--head', 'feat/1-x abc'], s.dir, { err });
  assert.match(refused, /^car-result: the head "feat\/1-x abc" is not a full commit/);
  assert.deepEqual(said, [`lane-exec: car-result.mjs exited 2: ${refused}\n`]);
  fs.writeFileSync(path.join(s.dir, 'put.mjs'), "console.log('first');\nconsole.log('car-result: put');\n");
  assert.equal(putHandBack([], s.dir, { script: path.join(s.dir, 'put.mjs'), err }), 'car-result: put');
  assert.equal(said.length, 1, 'a put that exits 0 says nothing on stderr');
});

// protects: [1836-fd9992] a turn that edits the primary checkout again where its git status already lists the file, unseen
test('[1836-fd9992] a second edit in the primary checkout is refused though its porcelain stays the same: modified, staged, untracked, in an untracked folder', () => {
  const s = setup({ plan: {} });
  git(s.repo, 'worktree', 'add', '-q', '-b', 'feat/1747-x', s.worktree, BASE);
  const at = (f) => path.join(s.repo, f);
  const write = (f, text) => {
    fs.mkdirSync(path.dirname(at(f)), { recursive: true });
    fs.writeFileSync(at(f), text);
  };
  for (const [f, text] of [['README.md', 'x\nonce\n'], ['VERSION', '0.7.43\n'], ['stray.txt', 'x\n'], ['notes/a.txt', 'a\n']]) write(f, text);
  git(s.repo, 'add', 'VERSION');
  const porcelain = () => execFileSync('git', ['-C', s.repo, 'status', '--porcelain', '-z'], { encoding: 'utf8' });
  const listed = porcelain();
  assert.deepEqual(listed.split('\0').filter(Boolean).sort(), [' M README.md', '?? notes/', '?? stray.txt', 'M  VERSION']);
  const before = { head: `feat/1747-x ${s.head()}`, primary: primaryPrint(s.repo) };
  const check = () => diffRefusal({ worktree: s.worktree, repo: s.repo, before, base: BASE, car: CAR, labels: ['rational-trains'] });
  assert.equal(check(), 'the turn changed no file');
  for (const [f, text, staged] of [['README.md', 'x\ntwice\n'], ['VERSION', '0.7.44\n', true], ['stray.txt', 'y\n'], ['notes/a.txt', 'b\n'], ['notes/b.txt', 'new\n']]) {
    const was = fs.existsSync(at(f)) ? fs.readFileSync(at(f), 'utf8') : null;
    write(f, text);
    if (staged) git(s.repo, 'add', f);
    assert.equal(porcelain(), listed, `${f}: the porcelain is the same`);
    assert.match(check(), /^the turn changed the primary checkout .*, outside the worktree$/, f);
    if (was === null) fs.rmSync(at(f));
    else write(f, was);
    if (staged) git(s.repo, 'add', f);
    assert.equal(check(), 'the turn changed no file', `${f} put back`);
  }
});

// protects: [1836-fe7f93] a done-ids hold that leaves its commit unpushed, so a second hold hands the car back at a head the forge never saw
test('[1836-fe7f93] a commit held by done-ids is pushed before the retry and the block, so the car is handed back at a pushed head', async () => {
  const hold = 'done-ids holds the car: [1747-aaaaaa] no test cites it';
  const held = [];
  const s = setup({ plan: { default: { files: FRAGMENT }, 2: { files: { 'lib/x.mjs': 'export const x = 2;\n' } } }, more: { doneIds: async () => (held.push(git(s.origin, 'rev-parse', branchName(CAR, 'Lane exec runs a car to Ready'))), hold) } });
  const { code, result } = await s.run(['--pr', String(PR)]);
  assert.deepEqual([code, result.status, result.block, result.turns], [2, 'blocked', `a check refused the change twice: ${hold}`, [1, 2]]);
  assert.equal(git(s.worktree, 'rev-list', '--count', `${BASE}..HEAD`), '2');
  assert.deepEqual(held, [git(s.worktree, 'rev-parse', 'HEAD^'), s.head()], 'each commit is on the forge before done-ids reads it');
  const args = s.calls.handBacks[0];
  assert.deepEqual([args[args.indexOf('--status') + 1], args[args.indexOf('--head') + 1]], ['blocked', s.head()]);
  assert.equal(s.calls.suites, 0, 'a held commit runs no suite');
});

// protects: [1836-45a712] a resumed car with an open PR but no --pr, blocked in its first turn and never handed back
test('[1836-45a712] a resumed car with no --pr finds its branch\'s open PR at the start, so a first turn that blocks is handed back', async () => {
  const s = setup({ plan: { default: { answer: { status: 'blocked', block: 'the issue cannot be read' } } }, more: { gh: (args) => (s.calls.forge.push(args), JSON.stringify([{ number: PR }])) } });
  const { code, result } = await s.run();
  assert.deepEqual([code, result.status, result.pr], [2, 'blocked', PR]);
  assert.deepEqual(s.calls.forge.map((a) => [a[1], a[a.indexOf('--head') + 1], a[a.indexOf('--state') + 1]]), [['list', 'feat/1747-lane-exec-runs-a-car', 'open']]);
  assert.deepEqual(s.calls.handBacks[0].slice(0, 8), ['--car', String(CAR), '--pr', String(PR), '--status', 'blocked', '--block', 'the issue cannot be read']);
  assert.equal(s.seen(1).input.turn, 1);

  const down = setup({ plan: { default: { answer: { status: 'blocked', block: 'x' } } }, more: { gh: () => { throw new Error('HTTP 503'); } } });
  const quiet = await down.run();
  assert.deepEqual([quiet.result.status, quiet.result.pr, quiet.result.handBack], ['blocked', null, null], 'a forge that cannot say is no PR, never a crash');
});
