import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { append } from '../../quality/journal.mjs';
import { record } from '../../quality/record.mjs';
import { lockedRevisions } from '../../train/locked-reports.mjs';
import { claudeAuthor, claudeResult, flagTest, writeTest } from '../../train/locked-tests.mjs';
import { lockedTestRefusal } from '../../train/queue-locked-tests.mjs';

process.env.RT_GCP_PROJECT = 'none';
delete process.env.RT_QUALITY_OFF;

const BASE = 'origin/train/0.7.43';
const TRAIN = 1751;
const DEVELOPER = { id: 'claude-code:5e6d5c4b-1111-4222-8333-944455556797/c3d4e5', host: 'claude-code', session: '5e6d5c4b-1111-4222-8333-944455556797', agent: 'c3d4e5', model: null, role: 'developer' };
const BODY = (car) => `**Developer effort:** high\n**Bug fix:** yes\n\nThe sum is off by one.\n\n## Done when\n\n- [ ] [${car}-5a5a5a] the sum adds`;
const ONE = 'node-tap node --test --test-reporter=tap --test-reporter-destination={report} {file}';
const SUM = (car, a, b, want) => `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { sum } from '../../lib/sum.mjs';\ntest('[${car}-5a5a5a] the sum adds', () => assert.equal(sum(${a}, ${b}), ${want}));\n`;
const STAND_IN = `import fs from 'node:fs';
import path from 'node:path';
const [answer, who] = process.argv.slice(2);
fs.readFileSync(0, 'utf8');
const log = JSON.parse(fs.existsSync(process.env.RT_STANDIN_LOG) ? fs.readFileSync(process.env.RT_STANDIN_LOG, 'utf8') : '[]');
const step = JSON.parse(fs.readFileSync(process.env.RT_STANDIN_PLAN, 'utf8'))[who]?.[log.filter((l) => l.who === who).length] ?? { answer: 'none', why: 'nothing planned' };
log.push({ who });
fs.writeFileSync(process.env.RT_STANDIN_LOG, JSON.stringify(log));
for (const [file, body] of Object.entries(step.files ?? {})) { fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true }); fs.writeFileSync(path.resolve(file), body); }
fs.writeFileSync(answer, JSON.stringify({ answer: step.answer, why: step.why ?? null }));
`;
const DOWN = { ok: false, error: 'the journal is down', written: {} };

const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** A car's worktree off a train branch on a bare origin, its GO in the journal, and a stand-in author per plan. */
async function car(n, plan) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `rt-1797-${n}-`));
  const [origin, repo, worktree] = ['origin.git', 'primary', `rt-wt-${n}`].map((d) => path.join(dir, d));
  execFileSync('git', ['init', '-q', '--bare', origin]);
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  for (const [k, v] of [['user.name', 'Test'], ['user.email', 't@example.com'], ['commit.gpgsign', 'false']]) git(repo, 'config', k, v);
  fs.mkdirSync(path.join(repo, 'lib'));
  fs.writeFileSync(path.join(repo, 'lib', 'sum.mjs'), 'export const sum = (a, b) => a + b + 1;\n');
  fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules/\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'start');
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'push', '-q', 'origin', 'main:train/0.7.43');
  git(repo, 'fetch', '-q', 'origin');
  git(repo, 'worktree', 'add', '-q', '-b', `fix/${n}-the-sum`, worktree, BASE);
  fs.writeFileSync(path.join(dir, 'stand-in.mjs'), STAND_IN);
  fs.writeFileSync(path.join(dir, 'plan.json'), JSON.stringify(plan));
  await append('gate_runs', [{ run_id: `g${n}`, source: 'gate', verdict: 'GO', train_issue: TRAIN, car_issue: n, bug_fix: true, locked_test: null, recorded_at: new Date().toISOString() }], { token: 'sqlite' });
  const env = { ...process.env, RT_TEST_ONE: ONE, RT_TEST_AUTHORS: 'codex', RT_EXECUTION: DEVELOPER.id, RT_STANDIN_PLAN: path.join(dir, 'plan.json'), RT_STANDIN_LOG: path.join(dir, 'log.json') };
  const comments = [];
  const deps = { issue: () => ({ title: 'The sum is off by one', body: BODY(n), text: `fenced\n${BODY(n)}`, labels: ['rational-trains'] }), author: () => {}, write: (t) => record(t, { env: {} }), comment: (to, body) => comments.push([to, body]) };
  const command = path.join(dir, 'stand-in.mjs');
  const write = (more = {}) => writeTest({ car: n, train: TRAIN, base: BASE, model: 'claude-opus-5-5', worktree, command, env }, { ...deps, ...more });
  const flag = (why, more = {}) => flagTest({ car: n, train: TRAIN, why, worktree, command, env }, { ...deps, ...more });
  const lock = () => lockedTestRefusal({ car: n, train: TRAIN, head: git(worktree, 'rev-parse', 'HEAD'), sh: (_, args) => git(worktree, ...args), env: { ...process.env, RT_QUALITY_OFF: '0' }, log: () => {}, authors: () => [DEVELOPER] });
  const fix = () => {
    fs.writeFileSync(path.join(worktree, 'lib', 'sum.mjs'), 'export const sum = (a, b) => a + b;\n');
    git(worktree, 'commit', '-q', '-am', `fix(#${n}): the sum`);
  };
  return { dir, worktree, comments, write, flag, lock, fix, file: `ci/test/bug-${n}.test.mjs` };
}

// protects: a Claude author's answer, usage, model or price misread from its JSON result, or a failed run read as an answer
test('claudeResult reads the answer, the usage, the model and the price, and says why a run gave none', () => {
  const said = { result: 'Done.\n```json\n{"answer":"locked","why":" the sum "}\n```', usage: { input_tokens: 10, cache_read_input_tokens: 200, cache_creation_input_tokens: 30, output_tokens: 7 }, modelUsage: { 'claude-haiku-4-5': { outputTokens: 1 }, 'claude-sonnet-5-5': { outputTokens: 90 } }, total_cost_usd: 0.42 };
  assert.deepEqual(claudeResult({ stdout: JSON.stringify(said), code: 0 }, 'claude-sonnet-5-5', 's1'), { answer: { answer: 'locked', why: 'the sum' }, error: null, execution: 'claude-code:s1', model: 'claude-sonnet-5-5', tokens: { input: 240, cached: 200, output: 7 }, cost: 0.42, billing: 'subscription' });
  const sparse = claudeResult({ stdout: JSON.stringify({ result: '{"answer":"none"}', usage: {} }), code: 0 }, 'claude-opus-5-5', 's2');
  assert.deepEqual([sparse.answer, sparse.tokens, sparse.cost, sparse.model], [{ answer: 'none', why: null }, { input: 0, cached: 0, output: 0 }, null, 'claude-opus-5-5']);

  const none = { answer: null, tokens: { input: null, cached: null, output: null }, cost: null, model: 'claude-opus-5-5' };
  for (const [run, error] of [
    [{ stdout: JSON.stringify({ is_error: true, result: 'Credit balance is too low\nmore' }) }, 'the session failed: Credit balance is too low'],
    [{ stdout: JSON.stringify({ result: 'I could not decide.' }), code: 0 }, 'no answer (exit 0)'],
    [{ stdout: '', error: 'ENOENT' }, 'no answer (ENOENT)'],
    [{ stdout: 'not json', signal: 'SIGTERM', code: null }, 'no answer (SIGTERM)'],
    [{ code: 1 }, 'no answer (exit 1)'],
  ]) {
    const got = claudeResult(run, 'claude-opus-5-5', 's3');
    assert.deepEqual({ answer: got.answer, tokens: got.tokens, cost: got.cost, model: got.model, error: got.error }, { ...none, error }, error);
  }
});

// protects: a Claude author started outside a fresh, restricted session on the developer's other model, or its result unread
test('claudeAuthor starts a fresh restricted claude -p session on the author\'s model in the worktree and reads its result', async () => {
  const calls = [];
  const run = async (text, o) => {
    calls.push([text, o]);
    return { code: 0, stdout: JSON.stringify({ result: '{"answer":"keep","why":"it holds"}', usage: { input_tokens: 5, output_tokens: 2 }, total_cost_usd: 0.01 }) };
  };
  const got = await claudeAuthor({ author: 'claude-other', harness: 'claude-code', model: 'claude-sonnet-5-5', effort: 'high' }, 'the prompt', { worktree: '/tmp/wt-1797', env: { PATH: process.env.PATH }, command: null, timeoutMs: 1234, rates: null }, run);
  const [[text, o]] = calls;
  assert.deepEqual([text, o.reviewer, o.cwd, o.timeoutMs], ['the prompt', 'sonnet', '/tmp/wt-1797', 1234]);
  const flag = (name) => o.args[o.args.indexOf(name) + 1];
  assert.deepEqual([flag('--model'), flag('--effort'), flag('--tools'), flag('--output-format')], ['claude-sonnet-5-5', 'high', 'Read,Grep,Glob,Write,Bash', 'json']);
  assert.ok(['-p', '--safe-mode', '--restricted', '--no-session-persistence'].every((a) => o.args.includes(a)), o.args.join(' '));
  assert.equal(got.execution, `claude-code:${flag('--session-id')}`, 'the execution is the session it started');
  assert.deepEqual([got.answer, got.tokens, got.cost, got.model], [{ answer: 'keep', why: 'it holds' }, { input: 5, cached: 0, output: 2 }, 0.01, 'claude-sonnet-5-5']);
});

// protects: a lock committed and never recorded read as locked, so the queue holds the car for good (#1797 L9)
test('a failed journal write in write is unrecorded, exit 2, never locked; the rerun records the lock and the queue passes it', async () => {
  const c = await car(9796, { codex: [{ answer: 'locked', files: { 'ci/test/bug-9796.test.mjs': SUM(9796, 1, 1, 2) } }] });
  try {
    const first = await c.write({ write: async () => DOWN });
    assert.equal(first.code, 2, JSON.stringify(first.result));
    const commit = git(c.worktree, 'rev-parse', 'HEAD');
    assert.deepEqual([first.result.state, first.result.commit, first.result.files], ['unrecorded', commit, [c.file]]);
    assert.match(first.result.why, /^the lock [0-9a-f]{7} is committed and not recorded \(the journal is down\): run locked-tests\.mjs write again, which records it$/);
    assert.deepEqual(await lockedRevisions(9796), []);
    assert.match(String(await c.lock()), /the journal holds no locked test/, 'the queue holds it');

    const down = await c.write({ write: async () => DOWN });
    assert.deepEqual([down.code, down.result.state, down.result.resumed], [2, 'unrecorded', true], 'a rerun whose record fails again is no lock either');
    const unread = await c.write({ revisions: async () => { throw new Error('no journal here'); } });
    assert.deepEqual([unread.code, unread.result.state], [2, 'refused']);
    assert.match(unread.result.why, /the journal could not be read for the lock's record \(no journal here\)/);

    const again = await c.write();
    assert.deepEqual([again.code, again.result.state, again.result.resumed, again.result.recorded, again.result.commit], [0, 'locked', true, 1, commit]);
    const [one] = await lockedRevisions(9796);
    assert.deepEqual([one.revision, one.state, one.commit, one.files.map((f) => f.path), one.model, one.harness], [1, 'locked', commit, [c.file], null, null]);
    assert.match(String(one.author), /^command:[0-9a-f-]{36}$/, "the author its commit's trailer names");
    assert.equal(one.files[0].blob, git(c.worktree, 'rev-parse', `${commit}:${c.file}`));
    c.fix();
    assert.equal(await c.lock(), null, 'the queue reads the recorded lock');
    const resumed = await c.write({ write: async () => assert.fail('a recorded lock is never written again') });
    assert.deepEqual([resumed.code, resumed.result.state, resumed.result.recorded], [0, 'locked', undefined]);
  } finally {
    fs.rmSync(c.dir, { recursive: true, force: true });
  }
});

// protects: a none answer that never reached the journal read as none, which the queue holds as no answer at all
test('a failed write of the none row is unrecorded, exit 2', async () => {
  const c = await car(9792, { codex: [{ answer: 'none', why: 'a wording, no code' }] });
  try {
    const { code, result } = await c.write({ write: async () => DOWN });
    assert.deepEqual([code, result.state, result.why], [2, 'unrecorded', 'the none answer was not recorded (the journal is down): run write again']);
  } finally {
    fs.rmSync(c.dir, { recursive: true, force: true });
  }
});

// protects: a revise or keep answer the journal never took read as answered, the revision lost to the queue (#1775 SK2)
test('a failed record of a revise or a keep is unrecorded, exit 2; the rerun of write records the revision', async () => {
  const file = 'ci/test/bug-9798.test.mjs';
  const c = await car(9798, {
    codex: [{ answer: 'locked', files: { [file]: SUM(9798, 1, 1, 2) } }],
    author: [{ answer: 'keep', why: 'one sum shows it' }, { answer: 'revise', why: 'two sums', files: { [file]: SUM(9798, 2, 2, 4), 'ci/test/more-9798.test.mjs': SUM(9798, 3, 3, 6) } }],
  });
  const lockDown = { write: (t) => (t.locked_tests ? Promise.resolve(DOWN) : record(t, { env: {} })) };
  try {
    const written = await c.write();
    assert.equal(written.code, 0, JSON.stringify(written.result));
    c.fix();
    const kept = await c.flag('one sum is too few', lockDown);
    assert.deepEqual([kept.code, kept.result.state, kept.result.why], [2, 'unrecorded', 'the keep was not recorded (the journal is down): flag again']);
    assert.equal((await lockedRevisions(9798)).length, 1);

    const revised = await c.flag('one sum is too few', lockDown);
    assert.deepEqual([revised.code, revised.result.state, revised.result.revision], [2, 'unrecorded', 2]);
    const commit = git(c.worktree, 'rev-parse', 'HEAD');
    assert.equal(revised.result.commit, commit);
    assert.match(revised.result.why, /is committed and not recorded \(the journal is down\): run locked-tests\.mjs write again/);
    assert.ok(!c.comments.some(([, body]) => /Locked test (revised|kept)/.test(body)), 'no answer is posted that the journal does not hold');
    assert.equal((await lockedRevisions(9798)).length, 1);

    const again = await c.write();
    assert.deepEqual([again.code, again.result.state, again.result.recorded, again.result.commit], [0, 'locked', 2, commit]);
    const [, two] = await lockedRevisions(9798);
    assert.deepEqual([two.revision, two.state, two.commit, two.files.map((f) => f.path)], [2, 'locked', commit, [file, 'ci/test/more-9798.test.mjs']]);
    assert.equal(await c.lock(), null, 'the queue holds the revision in force');
  } finally {
    fs.rmSync(c.dir, { recursive: true, force: true });
  }
});

// protects: a rerun on a branch cut again numbering its lock after the old cut's rows, which the queue holds for good (S1, C1)
test('a rerun on a branch cut again records its lock as revision 1, never after the old cut\'s rows', async () => {
  const c = await car(9800, { codex: [{ answer: 'locked', files: { 'ci/test/bug-9800.test.mjs': SUM(9800, 1, 1, 2) } }, { answer: 'locked', files: { 'ci/test/recut-9800.test.mjs': SUM(9800, 2, 2, 4) } }] });
  try {
    assert.equal((await c.write()).code, 0);
    git(c.worktree, 'reset', '-q', '--hard', BASE);
    // a path of its own: the journal keeps one row per car, revision and path within a minute
    const cut = await c.write({ write: async () => DOWN });
    assert.deepEqual([cut.code, cut.result.state], [2, 'unrecorded']);
    const again = await c.write();
    assert.deepEqual([again.code, again.result.recorded], [0, 1]);
    const revisions = await lockedRevisions(9800);
    assert.deepEqual(revisions.map((r) => [r.revision, r.commit, r.files.map((f) => f.path)]), [[1, cut.result.commit, ['ci/test/recut-9800.test.mjs']]]);
    c.fix();
    assert.equal(await c.lock(), null);
  } finally {
    fs.rmSync(c.dir, { recursive: true, force: true });
  }
});

// protects: a lock or keep whose rows the journal took read as unrecorded because a later table failed (S2)
test('a write whose locked_tests rows landed and whose event did not is recorded, never unrecorded', async () => {
  const c = await car(9802, { codex: [{ answer: 'locked', files: { 'ci/test/bug-9802.test.mjs': SUM(9802, 1, 1, 2) } }], author: [{ answer: 'keep', why: 'one sum shows it' }] });
  const eventDown = { write: async (t) => (t.locked_tests ? { ...(await record({ locked_tests: t.locked_tests }, { env: {} })), ok: false, error: 'car_events is down' } : record(t, { env: {} })) };
  try {
    const written = await c.write(eventDown);
    assert.deepEqual([written.code, written.result.state], [0, 'locked'], JSON.stringify(written.result));
    c.fix();
    const kept = await c.flag('one sum is too few', eventDown);
    assert.deepEqual([kept.code, kept.result.state, kept.result.revision], [0, 'kept', 2]);
    assert.ok(c.comments.some(([, body]) => /Locked test kept/.test(body)), 'the keep is posted');
    assert.equal((await lockedRevisions(9802)).length, 2);
  } finally {
    fs.rmSync(c.dir, { recursive: true, force: true });
  }
});
