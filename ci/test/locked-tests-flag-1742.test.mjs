import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { CODEX_MODEL } from '../../cloud-reviewer/codex-train.mjs';
import { append, query } from '../../quality/journal.mjs';
import { record } from '../../quality/record.mjs';
import { lockedRevisions } from '../../train/locked-reports.mjs';
import { flagTest, main, writeTest } from '../../train/locked-tests.mjs';
import { lockedTestRefusal } from '../../train/queue-locked-tests.mjs';
import { installRelease, pinned } from './fixtures/laid-release.mjs';

process.env.RT_GCP_PROJECT = 'none';
delete process.env.RT_QUALITY_OFF;

const BASE = 'origin/train/0.7.43';
const TRAIN = 1751;
const DEVELOPER = { id: 'claude-code:7e6d5c4b-1111-4222-8333-944455556666/b2c3d4', host: 'claude-code', session: '7e6d5c4b-1111-4222-8333-944455556666', agent: 'b2c3d4', model: null, role: 'developer' };
const BODY = (car) => `**Developer effort:** high\n**Bug fix:** yes\n\nThe sum is off by one.\n\n## Done when\n\n- [ ] [${car}-5a5a5a] the sum adds`;
const ONE = 'node-tap node --test --test-reporter=tap --test-reporter-destination={report} {file}';
const SUM = (car, a, b, want) => `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { sum } from '../../lib/sum.mjs';\ntest('[${car}-5a5a5a] the sum adds', () => assert.equal(sum(${a}, ${b}), ${want}));\n`;
const STAND_IN = `import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
const [answer, who] = process.argv.slice(2);
const text = fs.readFileSync(0, 'utf8');
const log = JSON.parse(fs.existsSync(process.env.RT_STANDIN_LOG) ? fs.readFileSync(process.env.RT_STANDIN_LOG, 'utf8') : '[]');
const step = JSON.parse(fs.readFileSync(process.env.RT_STANDIN_PLAN, 'utf8'))[who]?.[log.filter((l) => l.who === who).length] ?? { answer: 'keep', why: 'nothing planned' };
const tree = Object.fromEntries(fs.readdirSync('.', { recursive: true }).filter((f) => !f.startsWith('.git') && fs.statSync(f).isFile()).map((f) => [f, fs.readFileSync(f, 'utf8')]));
const commits = execFileSync('git', ['log', '--all', '--format=%s'], { encoding: 'utf8' }).trim().split('\\n');
const modules = { lane: fs.existsSync('node_modules/.lane'), pkg: fs.existsSync('node_modules/pkg/index.js') };
const probe = step.sees ? spawnSync(process.execPath, ['--input-type=module', '-e', 'console.log(JSON.stringify(await import(process.argv[1])))', step.sees], { encoding: 'utf8' }) : null;
const bin = step.runs ? spawnSync(process.execPath, [step.runs], { encoding: 'utf8' }) : null;
log.push({ who, execution: process.env.RT_EXECUTION, prompt: text, cwd: process.cwd(), tree, commits, modules, ...(probe ? { sees: probe.stdout.trim() || probe.stderr.trim() } : {}), ...(bin ? { runs: bin.stdout.trim() || bin.stderr.trim() } : {}) });
if (step.readOnly) { fs.mkdirSync(step.readOnly, { recursive: true }); fs.writeFileSync(path.join(step.readOnly, 'kept'), ''); fs.chmodSync(step.readOnly, 0o555); }
fs.writeFileSync(process.env.RT_STANDIN_LOG, JSON.stringify(log));
for (const [file, body] of Object.entries(step.files ?? {})) { fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true }); fs.writeFileSync(path.resolve(file), body); }
fs.writeFileSync(answer, JSON.stringify({ answer: step.answer, why: step.why ?? null }));
`;

const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
let at = 0;
const stamp = () => new Date(Date.UTC(2026, 10, 28, 12, 0, at++)).toISOString();

/** A car's worktree off a train branch on a bare origin, its test written by a stand-in author, and the developer's fix committed. */
async function lockedCar(car, plan, files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `rt-1742-${car}-`));
  const [origin, repo, worktree] = ['origin.git', 'primary', `rt-wt-${car}`].map((d) => path.join(dir, d));
  execFileSync('git', ['init', '-q', '--bare', origin]);
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  for (const [k, v] of [['user.name', 'Test'], ['user.email', 't@example.com'], ['commit.gpgsign', 'false']]) git(repo, 'config', k, v);
  fs.mkdirSync(path.join(repo, 'lib'));
  fs.writeFileSync(path.join(repo, 'lib', 'sum.mjs'), 'export const sum = (a, b) => a + b + 1;\n');
  fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules/\n');
  fs.writeFileSync(path.join(repo, 'package-lock.json'), '{"lockfileVersion":3}\n');
  for (const [f, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
    fs.writeFileSync(path.join(repo, f), body);
  }
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'start');
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'push', '-q', 'origin', 'main:train/0.7.43');
  git(repo, 'fetch', '-q', 'origin');
  git(repo, 'worktree', 'add', '-q', '-b', `fix/${car}-the-sum`, worktree, BASE);
  fs.writeFileSync(path.join(dir, 'stand-in.mjs'), STAND_IN);
  fs.writeFileSync(path.join(dir, 'plan.json'), JSON.stringify(plan));
  const env = { ...process.env, RT_TEST_ONE: ONE, RT_TEST_AUTHORS: 'codex', RT_EXECUTION: DEVELOPER.id, RT_STANDIN_PLAN: path.join(dir, 'plan.json'), RT_STANDIN_LOG: path.join(dir, 'log.json') };
  const calls = { comments: [], authors: [] };
  const deps = { issue: () => ({ title: 'The sum is off by one', body: BODY(car), text: `fenced\n${BODY(car)}`, labels: ['rational-trains'] }), author: (c, who) => calls.authors.push(who.id), write: (t) => record(t, { env: {} }), comment: (n, body) => calls.comments.push([n, body]) };
  const command = path.join(dir, 'stand-in.mjs');
  const written = await writeTest({ car, train: TRAIN, base: BASE, model: 'claude-opus-5-5', worktree, command, env }, deps);
  assert.equal(written.code, 0, JSON.stringify(written.result));
  fs.writeFileSync(path.join(worktree, 'lib', 'sum.mjs'), 'export const sum = (a, b) => a + b;\n');
  git(worktree, 'commit', '-q', '-am', `fix(#${car}): the sum`);
  await append('gate_runs', [{ run_id: `g${car}`, source: 'gate', verdict: 'GO', train_issue: TRAIN, car_issue: car, bug_fix: true, locked_test: null, recorded_at: stamp() }], { token: 'sqlite' });
  const flag = (why, o = {}) => flagTest({ car, train: TRAIN, why, worktree, command, env, ...o }, deps);
  const log = () => JSON.parse(fs.readFileSync(env.RT_STANDIN_LOG, 'utf8'));
  const events = async (stage) => (await query(`SELECT detail, head, pr FROM \`{{project}}.{{dataset}}.car_events\` WHERE stage = '${stage}' AND branch = 'fix/${car}-the-sum' ORDER BY recorded_at`, { token: 'sqlite', from: 'write' }));
  const lock = async () => lockedTestRefusal({ car, train: TRAIN, head: git(worktree, 'rev-parse', 'HEAD'), sh: (_, args) => git(worktree, ...args), env: { ...process.env, RT_QUALITY_OFF: '0' }, log: () => {}, authors: () => [DEVELOPER] });
  return { dir, origin, worktree, env, deps, calls, flag, log, events, lock, file: `ci/test/bug-${car}.test.mjs`, written: written.result };
}

// protects: a developer's flag lost, unsaid on the PR, or answered by anything but a fresh session given the flag's words
test('[1742-7314cd] locked-tests.mjs flag records the developer\'s flag with its reason, posts it, and starts the author again', async () => {
  const car = 9842;
  const c = await lockedCar(car, { codex: [{ answer: 'locked', files: { [`ci/test/bug-${car}.test.mjs`]: SUM(car, 1, 1, 2) } }], author: [{ answer: 'keep', why: 'the test reads the bug as the issue says' }] });
  try {
    const head = git(c.worktree, 'rev-parse', 'HEAD');
    const { code, result } = await c.flag('it asserts one sum only', { finding: 'R1S2', pr: 77 });
    assert.equal(code, 0, JSON.stringify(result));
    assert.deepEqual((await c.events('test_flagged')).map((e) => [e.detail, e.head, Number(e.pr)]), [['flag 1 (R1S2): it asserts one sum only', head, 77]]);
    const [[on, body]] = c.calls.comments;
    assert.equal(on, 77, 'on the PR, so the reviewers see it');
    assert.match(body, /^\*\*Locked test flagged \(#1742\):\*\* flag 1 of 2 on ` ci\/test\/bug-9842\.test\.mjs `, for the finding ` R1S2 `/);
    assert.ok(body.includes('it asserts one sum only'));
    const [, again] = c.log();
    assert.equal(again.who, 'author');
    assert.notEqual(again.execution, DEVELOPER.id);
    assert.notEqual(again.execution, c.written.author, 'a new session, the old one is gone');
    assert.ok(again.prompt.includes('flag 1 (R1S2): it asserts one sum only') && again.prompt.includes(`- ${c.file}`), 'the author is given the flag and the locked files');

    const printed = [];
    const run = (argv) => main(argv, { ...c.deps, env: c.env, out: (t) => printed.push(t) });
    assert.equal(await run(['flag', '--car', String(car), '--worktree', c.worktree]), 64, 'a flag says why');
    assert.equal(await run(['flag', '--car', String(car), '--why', 'x', '--finding', 'R1 S2']), 64);
    fs.writeFileSync(path.join(c.worktree, 'lib', 'sum.mjs'), 'export const sum = () => 2;\n');
    assert.equal(await run(['flag', '--car', String(car), '--why', 'wrong', '--worktree', c.worktree]), 2);
    assert.match(printed.join(''), /the worktree is not clean: commit your work, then flag/);
    assert.deepEqual((await flagTest({ car: 9844, why: 'wrong', worktree: c.worktree }, { ...c.deps })).result, { car: 9844, state: 'refused', why: '#9844 has no locked test to flag' });
  } finally {
    fs.rmSync(c.dir, { recursive: true, force: true });
  }
});

// protects: an answer unrecorded, a keep that moves the lock, a revision that loosens the test past the bug, or one that touches code
test('[1742-37c262] the author revises the test or keeps it, both answers go into the journal, and the queue holds the lock in force', async () => {
  const car = 9846;
  const file = `ci/test/bug-${car}.test.mjs`;
  const c = await lockedCar(car, {
    codex: [{ answer: 'locked', files: { [file]: SUM(car, 1, 1, 2) } }],
    author: [
      { answer: 'keep', why: 'one sum shows the bug' },
      { answer: 'revise', why: 'loosened', files: { [file]: SUM(car, 0, 0, 1).replace('assert.equal(sum(0, 0), 1)', "assert.equal(typeof sum, 'function')") } },
      { answer: 'revise', why: 'and the code', files: { 'lib/sum.mjs': 'export const sum = () => 4;\n' } },
      { answer: 'revise', why: 'two sums now', files: { [file]: SUM(car, 2, 2, 4), [`ci/test/more-${car}.test.mjs`]: SUM(car, 3, 3, 6) } },
    ],
  });
  try {
    const [blob] = (await lockedRevisions(car)).at(-1).files.map((f) => f.blob);
    const kept = await c.flag('one sum is too few');
    assert.deepEqual([kept.code, kept.result.state, kept.result.revision], [0, 'kept', 2]);
    assert.equal(git(c.worktree, 'status', '--porcelain'), '');
    const [, two] = await lockedRevisions(car);
    assert.deepEqual([two.state, two.commit, two.files, two.author], ['kept', c.written.commit, [{ path: file, blob }], kept.result.author]);
    assert.equal(two.reason, 'flag 1: one sum is too few · keep: one sum shows the bug');
    assert.equal(await c.lock(), null, 'a keep holds the same blobs');

    const head = git(c.worktree, 'rev-parse', 'HEAD');
    for (const [why, said] of [['too loose', `${file} passes on the car's base: the revision shows no bug`], ['the code', "the author changed files that were there outside its lock, or deleted one: lib/sum.mjs"]]) {
      const refused = await c.flag(why);
      assert.deepEqual([refused.code, refused.result.state, refused.result.why], [3, 'unanswered', said]);
      assert.equal(git(c.worktree, 'rev-parse', 'HEAD'), head);
      assert.equal(git(c.worktree, 'status', '--porcelain'), '', 'a refused answer is taken out of the tree');
    }
    assert.equal((await lockedRevisions(car)).length, 2, 'and records no revision');
    const spent = await query(`SELECT revision, state, path, reason, billing FROM \`{{project}}.{{dataset}}.locked_tests\` WHERE car_issue = ${car} AND state = 'unanswered' ORDER BY recorded_at`, { token: 'sqlite', from: 'write' });
    assert.deepEqual(spent.map((r) => [Number(r.revision), r.path.startsWith('unanswered:command:'), r.billing]), [[2, true, 'none'], [2, true, 'none']], "C1: each unanswered attempt keeps its run's figures, beside the lock");
    assert.match(spent[0].reason, /^flag 2: too loose · unanswered: /);
    assert.equal(git(c.worktree, 'worktree', 'list').split('\n').length, 2, "the base's own worktree is removed");

    const revised = await c.flag('the fixture is wrong');
    assert.deepEqual([revised.code, revised.result.state, revised.result.revision, revised.result.files, revised.result.pushed], [0, 'revised', 3, [file, `ci/test/more-${car}.test.mjs`], true], JSON.stringify(revised.result));
    const commit = git(c.worktree, 'rev-parse', 'HEAD');
    assert.equal(git(c.worktree, 'rev-parse', 'HEAD^'), head);
    assert.equal(git(c.worktree, 'log', '-1', '--format=%s'), `test(#${car}): revise the locked test, flag 2`);
    assert.match(git(c.worktree, 'log', '-1', '--format=%b'), new RegExp(`^Locked-Test-Author: ${revised.result.author}\nLocked-Test-Model: unknown`));
    assert.equal(git(c.origin, 'rev-parse', `fix/${car}-the-sum`), commit, 'pushed');
    const three = (await lockedRevisions(car)).at(-1);
    assert.deepEqual([three.revision, three.state, three.commit, three.files.map((f) => [f.path, f.blob])], [3, 'locked', commit, [file, `ci/test/more-${car}.test.mjs`].map((f) => [f, git(c.worktree, 'rev-parse', `HEAD:${f}`)])]);
    assert.equal(await c.lock(), null, "the revision is the lock in force, and the queue passes it");
    assert.deepEqual((await c.events('test_kept')).length + (await c.events('test_revised')).length, 2);
    assert.deepEqual(c.calls.authors, [c.written.author, kept.result.author, revised.result.author], 'each answer recorded as a tester, never a developer');

    fs.writeFileSync(path.join(c.worktree, file), SUM(car, 0, 0, 0));
    git(c.worktree, 'commit', '-q', '-am', 'the developer edits the test');
    assert.match(String(await c.lock()), /changed: ci\/test\/bug-9846\.test\.mjs/, 'the developer never edits it: the queue holds');
    const after = await c.flag('my edit is right');
    assert.deepEqual([after.code, after.result.why], [2, `a locked file at HEAD is not the record's (${file}): put it back as the author's commit ${commit.slice(0, 7)} has it, then flag`], 'R1S1: a flag never locks the developer\'s edit as the author\'s');
  } finally {
    fs.rmSync(c.dir, { recursive: true, force: true });
  }
});

// protects: a test contested for ever, a third flag that starts the author again, or a block nobody reads
test('[1742-55b046] a third flag blocks the car with a line the owner reads, and starts no author', async () => {
  const car = 9848;
  const c = await lockedCar(car, { codex: [{ answer: 'locked', files: { [`ci/test/bug-${car}.test.mjs`]: SUM(car, 1, 1, 2) } }], author: [{ answer: 'keep', why: 'it stands' }, { answer: 'keep', why: 'it still stands' }] });
  try {
    for (const why of ['first', 'second']) assert.equal((await c.flag(why)).result.state, 'kept');
    const runs = c.log().length;
    const { code, result } = await c.flag('third', { pr: 78 });
    assert.equal(code, 4);
    assert.deepEqual([result.state, result.flag, result.block], ['blocked', 3, 'locked test contested three times']);
    assert.match(String(result.why), /^#9848: locked test contested three times\. Two flags were answered .*\(car-result\.mjs --block "locked test contested three times".* the owner reads it with the train's report$/);
    assert.equal(c.log().length, runs, 'no author is started');
    assert.equal((await lockedRevisions(car)).length, 3);
    assert.equal((await c.events('test_flagged')).at(-1).detail, 'locked test contested three times: flag 3: third');
    const [on, body] = c.calls.comments.at(-1);
    assert.equal(on, 78);
    assert.match(body, /^\*\*⛔ Locked test contested three times \(#1742\):\*\* #9848 stops at its stage and is handed back blocked\./);
  } finally {
    fs.rmSync(c.dir, { recursive: true, force: true });
  }
});

// protects: a flag answered by another harness or model than the test's author, or by Codex off the ChatGPT plan
test('[1742-37c262] the author is started again on the harness and model of the revision in force', async () => {
  const c = await lockedCar(9850, { codex: [{ answer: 'locked', files: { 'ci/test/bug-9850.test.mjs': SUM(9850, 1, 1, 2) } }] });
  try {
    const [first] = await lockedRevisions(9850);
    const seen = [];
    const run = async (who) => (seen.push([who.harness, who.model]), { answer: null, error: 'no answer (exit 1)', execution: 'codex:x', model: null, seconds: 0, tokens: { input: null, cached: null, output: null }, cost: null, billing: 'none' });
    const ask = (lock, login = () => ({ login: { kind: 'chatgpt' }, skip: null })) => flagTest({ car: 9850, why: 'wrong', worktree: c.worktree, env: c.env }, { ...c.deps, revisions: async () => [first, { ...first, revision: 2, ...lock }], run, login });
    assert.deepEqual((await ask({ harness: 'claude-code', model: 'claude-sonnet-5-5' })).result, { car: 9850, state: 'unanswered', flag: 2, why: 'no answer (exit 1)', author: 'codex:x' });
    await ask({ harness: 'codex', model: 'gpt-6.1-sol' });
    assert.deepEqual(seen, [['claude-code', 'claude-sonnet-5-5'], ['codex', CODEX_MODEL]]);
    assert.equal((await ask({ harness: 'codex' }, () => ({ login: null, skip: 'Codex: no ChatGPT login' }))).result.why, 'Codex: no ChatGPT login');
    assert.match(String((await ask({ harness: null, model: null })).result.why), /^revision 2 names no harness and Claude model to start again/);
    assert.equal(seen.length, 2, 'neither is run');

    const edits = async (who, text, on) => (fs.writeFileSync(path.join(on.worktree, 'ci/test/bug-9850.test.mjs'), SUM(9850, 2, 2, 4)), { ...(await run({})), answer: { answer: 'revise', why: 'sharper' } });
    const thrown = await flagTest({ car: 9850, why: 'wrong', worktree: c.worktree, env: c.env }, { ...c.deps, revisions: async () => [first, { ...first, revision: 2, harness: 'claude-code', model: 'claude-sonnet-5-5' }], run: edits, one: () => { throw new Error('spawn node ENOENT'); } });
    assert.deepEqual([thrown.result.state, thrown.result.why], ['unanswered', 'the answer could not be checked: spawn node ENOENT']);
    assert.equal(git(c.worktree, 'status', '--porcelain'), '', "a check that throws still takes the author's edit out of the tree");
  } finally {
    fs.rmSync(c.dir, { recursive: true, force: true });
  }
});

// protects: a revising author shown the developer's fix, or a revision that overwrites the developer's own file
test('[1825-ee37f9] the revising author works at the car\'s base with the lock in force, apart from the developer\'s commits', async () => {
  const car = 9852;
  const file = `ci/test/bug-${car}.test.mjs`;
  const mine = `ci/test/mine-${car}.test.mjs`;
  const c = await lockedCar(car, {
    codex: [{ answer: 'locked', files: { [file]: SUM(car, 1, 1, 2) } }],
    author: [
      { answer: 'keep', why: 'it stands' },
      { answer: 'revise', why: 'one more', files: { [mine]: SUM(car, 2, 2, 4) } },
      { answer: 'keep', why: 'left a folder', readOnly: 'stuck' },
      { answer: 'revise', why: 'two sums', files: { [file]: SUM(car, 2, 2, 4) } },
    ],
  });
  try {
    for (const [f, body] of [['node_modules/.lane/turn-1.events.jsonl', 'the developer diff\n'], ['node_modules/pkg/index.js', 'export {};\n']]) {
      fs.mkdirSync(path.dirname(path.join(c.worktree, f)), { recursive: true });
      fs.writeFileSync(path.join(c.worktree, f), body);
    }
    const kept = await c.flag('too few');
    assert.equal(kept.result.state, 'kept', JSON.stringify(kept.result));
    const [, seen] = c.log();
    assert.deepEqual(seen.modules, { lane: false, pkg: true }, "the car's packages, never the lane's logs");
    assert.ok(fs.existsSync(path.join(c.worktree, 'node_modules/pkg/index.js')), "the car's own node_modules is left whole");
    assert.equal(seen.tree['lib/sum.mjs'], 'export const sum = (a, b) => a + b + 1;\n', "the base's code, not the fix");
    assert.equal(seen.tree[file], SUM(car, 1, 1, 2), 'the lock in force');
    assert.ok(!seen.commits.some((s) => s.startsWith(`fix(#${car})`) || s.startsWith(`test(#${car})`)), `no commit of the car's branch: ${seen.commits}`);
    assert.notEqual(path.resolve(seen.cwd), path.resolve(c.worktree));
    assert.ok(seen.prompt.includes(`in the folder ${seen.cwd}`), 'the prompt names the tree the author is in');
    assert.ok(!fs.existsSync(seen.cwd), "the author's tree is removed");

    fs.writeFileSync(path.join(c.worktree, mine), "the developer's own\n");
    git(c.worktree, 'add', mine);
    git(c.worktree, 'commit', '-q', '-m', 'the developer adds a file');
    const head = git(c.worktree, 'rev-parse', 'HEAD');
    const clash = await c.flag('add one');
    assert.deepEqual([clash.result.state, clash.result.why], ['unanswered', `the author's new file is the developer's at the car's head: ${mine}`]);
    assert.equal(fs.readFileSync(path.join(c.worktree, mine), 'utf8'), "the developer's own\n");

    const stuck = await c.flag('a folder it cannot remove');
    const { cwd } = c.log().at(-1);
    if (fs.existsSync(path.join(cwd, 'stuck'))) fs.chmodSync(path.join(cwd, 'stuck'), 0o755);
    fs.rmSync(cwd, { recursive: true, force: true });
    assert.deepEqual([stuck.result.state, stuck.result.why], ['unanswered', 'the author answered keep and changed the tree'], 'a tree left behind never replaces the answer');
    assert.equal(git(c.worktree, 'status', '--porcelain'), '');

    const revised = await c.flag('the fixture is wrong');
    assert.deepEqual([revised.code, revised.result.state, revised.result.files], [0, 'revised', [file]], JSON.stringify(revised.result));
    assert.equal(git(c.worktree, 'rev-parse', 'HEAD^'), head, "committed on the car's head");
    assert.equal(fs.readFileSync(path.join(c.worktree, 'lib/sum.mjs'), 'utf8'), 'export const sum = (a, b) => a + b;\n', "the developer's fix stays");
    assert.equal(fs.readFileSync(path.join(c.worktree, file), 'utf8'), SUM(car, 2, 2, 4));
  } finally {
    fs.rmSync(c.dir, { recursive: true, force: true });
  }
});

const LIB = (plus) => `import { name } from 'dep';\nexport const sum = (a, b) => a + b${plus};\nexport const seen = { dep: name, two: sum(1, 1) };\n`;

// protects: a correct revision refused as passing at the base because the author's tree resolved a workspace package or its executable to the car's fix, or could not be made beside an unreadable folder
test("[1913-b8d7f6] in a workspace product, the revising author and the base run see the base's workspace package and its own dependencies, not the car's", async () => {
  const car = 9854;
  const [file, ws] = [`ci/test/bug-${car}.test.mjs`, `ci/test/ws-${car}.test.mjs`];
  const viaPackage = `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { sum } from '@x/lib';\ntest('[${car}-5a5a5a] the package sums', () => assert.equal(sum(1, 1), 2));\n`;
  const c = await lockedCar(car, {
    codex: [{ answer: 'locked', files: { [file]: SUM(car, 1, 1, 2) } }],
    author: [{ answer: 'revise', why: 'through the package', sees: '@x/lib', runs: 'node_modules/.bin/sum-it', files: { [ws]: viaPackage } }],
  }, { 'packages/lib/package.json': '{"name":"@x/lib","type":"module","exports":"./index.mjs"}\n', 'packages/lib/index.mjs': LIB(' + 1'), 'packages/lib/bin.mjs': "import { sum } from './index.mjs';\nconsole.log(sum(1, 1));\n" });
  const data = path.join(c.worktree, 'data');
  try {
    fs.mkdirSync(path.join(data, 'db'), { recursive: true });
    fs.chmodSync(data, 0);
    fs.mkdirSync(path.join(c.worktree, 'node_modules/.bin'), { recursive: true });
    fs.symlinkSync('../@x/lib/bin.mjs', path.join(c.worktree, 'node_modules/.bin/sum-it'));
    for (const [f, body] of [['packages/lib/node_modules/dep/package.json', '{"name":"dep","type":"module","exports":"./index.mjs"}\n'], ['packages/lib/node_modules/dep/index.mjs', "export const name = 'dep';\n"]]) {
      fs.mkdirSync(path.dirname(path.join(c.worktree, f)), { recursive: true });
      fs.writeFileSync(path.join(c.worktree, f), body);
    }
    fs.mkdirSync(path.join(c.worktree, 'node_modules/@x'), { recursive: true });
    fs.symlinkSync('../../packages/lib', path.join(c.worktree, 'node_modules/@x/lib'));
    fs.writeFileSync(path.join(c.worktree, 'packages/lib/index.mjs'), LIB(''));
    git(c.worktree, 'commit', '-q', '-am', `fix(#${car}): the package's sum`);

    const revised = await c.flag('the bug is in the package');
    assert.deepEqual([revised.code, revised.result.state, revised.result.files], [0, 'revised', [file, ws]], JSON.stringify(revised.result));
    const seen = c.log().at(-1);
    assert.deepEqual(JSON.parse(seen.sees), { seen: { dep: 'dep', two: 3 } }, `the base's package, its dependency from its own node_modules: ${seen.sees}`);
    assert.equal(seen.runs, '3', "the package's executable runs the base's code too");
    assert.ok(!fs.existsSync(seen.cwd), "the author's tree is removed");
    assert.equal(fs.readlinkSync(path.join(c.worktree, 'node_modules/@x/lib')), '../../packages/lib', "the car's own links are left whole");
    assert.ok(fs.existsSync(path.join(c.worktree, 'packages/lib/node_modules/dep/index.mjs')));
  } finally {
    if (fs.existsSync(data)) fs.chmodSync(data, 0o755);
    fs.rmSync(c.dir, { recursive: true, force: true });
  }
});

// protects: a locked test's events filed under its branch alone, or under any car but the one it locks
test('[2000-684d66] a locked test\'s written, flagged and kept events name their car', async () => {
  const car = 9856;
  const c = await lockedCar(car, { codex: [{ answer: 'locked', files: { [`ci/test/bug-${car}.test.mjs`]: SUM(car, 1, 1, 2) } }], author: [{ answer: 'keep', why: 'one sum shows the bug' }] });
  try {
    assert.equal((await c.flag('it asserts one sum only', { pr: 77 })).code, 0);
    const rows = await query(`SELECT stage, car_issue FROM \`{{project}}.{{dataset}}.car_events\` WHERE branch = 'fix/${car}-the-sum' ORDER BY recorded_at`, { token: 'sqlite', from: 'write' });
    assert.deepEqual(rows.map((r) => [r.stage, Number(r.car_issue)]), [['test_written', car], ['test_flagged', car], ['test_kept', car]]);
  } finally {
    fs.rmSync(c.dir, { recursive: true, force: true });
  }
});

// protects: a locked test's revision judged in a tree with no factory, or on another commit's release (integration)
test("[2752-af77f7] the author's tree holds the release the car's base pins, which no commit of it carries", async () => {
  const car = 9858;
  const c = await lockedCar(car, { codex: [{ answer: 'locked', files: { [`ci/test/bug-${car}.test.mjs`]: SUM(car, 1, 1, 2) } }], author: [{ answer: 'keep', why: 'it shows the bug' }] }, pinned(installRelease(os.homedir(), '0.9.0')));
  try {
    fs.writeFileSync(path.join(c.worktree, 'rational-trains.pin'), fs.readFileSync(path.join(c.worktree, 'rational-trains.pin'), 'utf8').replace('v0.9.0', 'v0.9.1'));
    git(c.worktree, 'commit', '-q', '-am', 'the car pins another');
    const { code, result } = await c.flag('one sum is too few');
    assert.deepEqual([code, result.state], [0, 'kept'], JSON.stringify(result));
    assert.equal(c.log().at(-1).tree['rational-trains/VERSION'], '0.9.0\n');
  } finally {
    fs.rmSync(c.dir, { recursive: true, force: true });
  }
});
