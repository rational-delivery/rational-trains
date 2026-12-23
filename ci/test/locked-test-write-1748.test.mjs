import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { tableSchema } from '../../quality/sqlite-schema.mjs';
import { diffRefusal, laneFile, lockOf, main as laneMain, primaryPrint } from '../../train/lane-exec.mjs';
import { main, writeTest } from '../../train/locked-tests.mjs';
import { testOne } from '../../train/one-test-run.mjs';

const CAR = 1748;
const BASE = 'origin/train/0.7.43';
const DEVELOPER = 'claude-code:the-developer-1748';
const BODY = '**Developer effort:** high\n**Bug fix:** yes\n\nThe bug.\n\n## Done when\n\n- [ ] [1748-77f4cb] the bug is gone';
const ONE = 'node-tap node --test --test-reporter=tap --test-reporter-destination={report} {file}';
const FAILS = "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('[1748-77f4cb] the bug', () => assert.equal(1 + 1, 3));\n";
const PASSES = FAILS.replace('1 + 1, 3', '1 + 1, 2');
const BROKEN = "import { nothing } from './no-such-file.mjs';\nnothing();\n";
const LEAKY = `import fs from 'node:fs';\nfs.writeFileSync(new URL('../../../test-env.json', import.meta.url), JSON.stringify(Object.keys(process.env).filter((k) => /TOKEN|KEY/.test(k))));\n${FAILS}`;
const HANGS = "import { test } from 'node:test';\ntest('[1748-77f4cb] hangs', () => new Promise(() => setTimeout(() => {}, 60_000)));\n";
const STAND_IN = `import fs from 'node:fs';
import path from 'node:path';
const [answer, who] = process.argv.slice(2);
const text = fs.readFileSync(0, 'utf8');
const log = JSON.parse(fs.existsSync(process.env.RT_STANDIN_LOG) ? fs.readFileSync(process.env.RT_STANDIN_LOG, 'utf8') : '[]');
const pass = log.filter((l) => l.who === who).length;
const step = JSON.parse(fs.readFileSync(process.env.RT_STANDIN_PLAN, 'utf8'))[who]?.[pass] ?? { answer: 'none', why: 'nothing planned for me' };
log.push({ who, execution: process.env.RT_EXECUTION, model: process.env.RT_EXECUTION_MODEL ?? null, retried: text.includes('did not run'), keys: Object.keys(process.env).filter((k) => /TOKEN|KEY/.test(k)) });
fs.writeFileSync(process.env.RT_STANDIN_LOG, JSON.stringify(log));
for (const [file, body] of Object.entries(step.files ?? {})) { fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true }); fs.writeFileSync(path.resolve(file), body); }
fs.writeFileSync(answer, '\`\`\`json\\n' + JSON.stringify({ answer: step.answer ?? 'locked', why: step.why ?? null }) + '\\n\`\`\`\\n');
console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 10, output_tokens: 5 } }));
`;

const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** A train branch on a bare origin, the car's worktree on its own branch from it, and a stand-in author per RT_TEST_AUTHORS name. */
function setup(plan, { body = BODY, car = CAR, ignore = 'node_modules/\n' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1748-'));
  const [origin, repo, worktree] = ['origin.git', 'primary', 'rt-wt-1748'].map((d) => path.join(dir, d));
  execFileSync('git', ['init', '-q', '--bare', origin]);
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  for (const [k, v] of [['user.name', 'Test'], ['user.email', 't@example.com'], ['commit.gpgsign', 'false']]) git(repo, 'config', k, v);
  fs.mkdirSync(path.join(repo, 'lib'));
  for (const [f, text] of [['.gitignore', ignore], ['lib/sum.mjs', 'export const sum = (a, b) => a + b + 1;\n'], ['ci/test/old.test.mjs', PASSES]]) {
    fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
    fs.writeFileSync(path.join(repo, f), text);
  }
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'start');
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'push', '-q', 'origin', 'main:train/0.7.43');
  git(repo, 'fetch', '-q', 'origin');
  git(repo, 'worktree', 'add', '-q', '-b', `fix/${car}-the-bug`, worktree, BASE);
  fs.writeFileSync(path.join(dir, 'stand-in.mjs'), STAND_IN);
  fs.writeFileSync(path.join(dir, 'plan.json'), JSON.stringify(plan));
  const env = { ...process.env, RT_TEST_ONE: ONE, RT_TEST_AUTHORS: 'codex,claude-other,claude-same', RT_EXECUTION: DEVELOPER, RT_STANDIN_PLAN: path.join(dir, 'plan.json'), RT_STANDIN_LOG: path.join(dir, 'log.json'), GH_TOKEN: 'never-passed' };
  const calls = { authors: [], writes: [] };
  const deps = { issue: () => ({ title: 'The sum is off by one', body, text: `fenced\n${body}`, labels: ['rational-trains'] }), author: (c, who) => calls.authors.push([c, who]), write: async (tables) => void calls.writes.push(tables) || { ok: true }, revisions: async () => calls.writes.flatMap((t) => t.locked_tests ?? []) };
  const write = (o = {}) => writeTest({ car, train: 1751, base: BASE, model: 'claude-opus-5-5', worktree, command: path.join(dir, 'stand-in.mjs'), env, ...o }, deps);
  const log = () => JSON.parse(fs.readFileSync(env.RT_STANDIN_LOG, 'utf8'));
  return { dir, origin, repo, worktree, env, deps, calls, write, log };
}

// protects: [2655-dd1b8e] a display name taken as a model, so the author may run on the developer's own
test('[2655-dd1b8e] write refuses a --model that is no model name, naming it, before any author starts', async () => {
  const s = setup({});
  const { code, result } = await s.write({ model: 'Sonnet 5.6' });
  assert.deepEqual([code, result.state], [2, 'refused'], JSON.stringify(result));
  assert.match(String(result.why), /^--model takes a model name .*, not "Sonnet 5\.6"$/);
  assert.ok(!fs.existsSync(s.env.RT_STANDIN_LOG), 'no author started');
  assert.deepEqual(s.calls, { authors: [], writes: [] });
});

// protects: a locked test written by the developer's own session, never run at the base, or recorded without its commit and blobs
test('[1748-77f4cb] write runs the first author RT_TEST_AUTHORS allows, never the developer\'s session, and records the commit and blob ids in locked_tests', async () => {
  const s = setup({ codex: [{ files: { 'ci/test/bug-1748.test.mjs': LEAKY } }] });
  const { code, result } = await s.write({ env: { ...s.env, OPENAI_API_KEY: 'sk-never-passed' } });
  assert.equal(code, 0, JSON.stringify(result));
  assert.deepEqual([result.state, result.by, result.files, result.pushed], ['locked', 'codex', ['ci/test/bug-1748.test.mjs'], true]);
  const [seen] = s.log();
  assert.match(seen.execution, /^command:[0-9a-f-]{36}$/);
  assert.notEqual(seen.execution, DEVELOPER, "a fresh session's identity, never the developer's");
  assert.deepEqual(seen.keys, [], 'no token reaches the author');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(s.dir, 'test-env.json'), 'utf8')), [], "S1: nor the author's test, run given no credential");

  const commit = git(s.worktree, 'rev-parse', 'HEAD');
  assert.equal(result.commit, commit);
  assert.equal(git(s.worktree, 'rev-parse', 'HEAD^'), git(s.worktree, 'rev-parse', BASE), 'one commit over the base');
  assert.equal(git(s.worktree, 'log', '-1', '--format=%s'), 'test(#1748): reproduce The sum is off by one');
  assert.match(git(s.worktree, 'log', '-1', '--format=%b'), new RegExp(`Locked-Test-Author: ${seen.execution}\nLocked-Test-Model: unknown`));
  assert.equal(git(s.origin, 'rev-parse', 'fix/1748-the-bug'), commit, 'pushed');
  assert.equal(git(s.worktree, 'status', '--porcelain'), '');

  assert.deepEqual(s.calls.authors.map(([c, who]) => [c, who.id]), [[CAR, seen.execution]], 'the author recorded as the tester');
  const [{ locked_tests: rows, car_events: events }] = s.calls.writes;
  const columns = new Set(tableSchema('locked_tests').map((f) => f.name));
  assert.deepEqual(rows.flatMap((r) => Object.keys(r).filter((k) => !columns.has(k))), []);
  assert.deepEqual(rows.map((r) => [r.car_issue, r.revision, r.state, r.path, r.commit, r.blob, r.author, r.train_issue, r.none_cause]), [[CAR, 1, 'locked', 'ci/test/bug-1748.test.mjs', commit, git(s.worktree, 'rev-parse', `${commit}:ci/test/bug-1748.test.mjs`), seen.execution, 1751, null]]);
  assert.deepEqual(events.map((e) => [e.stage, e.head, e.branch]), [['test_written', commit, 'fix/1748-the-bug']]);

  const printed = [];
  const out = path.join(s.dir, 'out.json');
  fs.writeFileSync(path.join(s.worktree, 'lib', 'sum.mjs'), 'export const sum = (a, b) => a + b;\n');
  git(s.worktree, 'commit', '-q', '-am', 'fix(#1748): the developer\'s turn');
  const again = await main(['write', '--car', String(CAR), '--train', '1751', '--base', BASE, '--worktree', s.worktree, '--out', out], { ...s.deps, env: s.env, out: (t) => printed.push(t) });
  assert.equal(again, 0, 'S2: a resumed car reads the lock its first write made');
  assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')), { car: CAR, state: 'locked', files: ['ci/test/bug-1748.test.mjs'], commit, resumed: true });
  assert.equal(s.calls.writes.length, 1, 'and records nothing again');
  assert.deepEqual(lockOf(again, printed.join('')), { files: ['ci/test/bug-1748.test.mjs'], block: null });
  assert.deepEqual(lockOf(2, '{"why":"the worktree is not clean"}'), { files: [], block: 'the locked test did not start: the worktree is not clean' });
  assert.deepEqual(lockOf(1, ''), { files: [], block: null }, 'a tool that failed never blocks the car');
});

// protects: a test that passes on the bug, or never loads, locked as its reproduction; a car stuck when no author can write one
test('[1748-0757ac] a test that does not fail on the car\'s base is refused and the next author tried, then the car is none: <why>', async () => {
  const s = setup({
    codex: [{ files: { 'ci/test/bug-1748.test.mjs': PASSES } }],
    'claude-other': [{ files: { 'ci/test/bug-1748.test.mjs': BROKEN } }, { files: { 'ci/test/bug-1748.test.mjs': BROKEN } }],
    'claude-same': [{ answer: 'none', why: 'a prompt wording, no code' }],
  });
  const { code, result } = await s.write();
  assert.equal(code, 3);
  assert.equal(result.state, 'none');
  assert.match(result.why, /^codex: ci\/test\/bug-1748\.test\.mjs passes on the car's base: it shows no bug; claude-other: none: the test did not run; claude-same: none: a prompt wording, no code$/);
  assert.deepEqual(s.log().map((l) => [l.who, l.retried, l.model]), [['codex', false, null], ['claude-other', false, 'claude-sonnet-5-6'], ['claude-other', true, 'claude-sonnet-5-6'], ['claude-same', false, 'claude-opus-5-5']], 'a file that did not load goes back to its author once, with the runner\'s lines');
  assert.equal(git(s.worktree, 'status', '--porcelain'), '', 'every refused answer is taken out of the tree');
  assert.equal(git(s.worktree, 'rev-parse', 'HEAD'), git(s.worktree, 'rev-parse', BASE), 'nothing committed');
  assert.deepEqual(s.calls.authors, []);
  assert.deepEqual(s.calls.writes.map((t) => t.locked_tests.map((r) => [r.state, r.path, r.revision, r.reason, r.none_cause])), [[['none', null, 1, result.why, 'author_none']]], 'one author answered none, whatever the others tried');

  const mended = setup({ codex: [{ files: { 'ci/test/bug-1748.test.mjs': BROKEN } }, { files: { 'ci/test/bug-1748.test.mjs': FAILS } }] });
  const second = await mended.write();
  assert.deepEqual([second.code, second.result.by], [0, 'codex'], 'mended on its one retry');
  const [row] = mended.calls.writes[0].locked_tests;
  assert.deepEqual([row.tokens_input, row.tokens_cached, row.tokens_output], [200, 20, 10], "C2: the revision's figures are both attempts'");
  assert.deepEqual(s.calls.writes[0].locked_tests.map((r) => [r.tokens_input, r.billing]), [[400, 'none']], "and the none row's are every attempt's, a stand-in's billing none");

  const ticks = [0, 0, 40 * 60_000 - 1500];
  const timeouts = [];
  const late = setup({ codex: [{ files: { 'ci/test/bug-1748.test.mjs': HANGS } }] });
  const ran = await writeTest({ car: CAR, train: 1751, base: BASE, model: 'claude-opus-5-5', worktree: late.worktree, command: path.join(late.dir, 'stand-in.mjs'), env: late.env }, {
    ...late.deps,
    now: () => ticks.shift() ?? 40 * 60_000,
    one: (f, o) => {
      timeouts.push(o.timeoutMs);
      return testOne(f, o);
    },
  });
  assert.deepEqual(timeouts, [1500], "C3: a file's run gets what is left of the budget");
  assert.deepEqual([ran.code, ran.result.why], [3, 'codex: out of time']);
  assert.equal(git(late.worktree, 'status', '--porcelain'), '', 'its files taken out before the none row');

  const wrong = setup({ codex: [{ files: { 'lib/sum.mjs': 'export const sum = (a, b) => a + b;\n' } }], 'claude-other': [{ files: { 'lib/helper.mjs': 'x', 'ci/test/bug-1748.test.mjs': FAILS } }], 'claude-same': [{ files: { 'ci/test/old.test.mjs': FAILS } }] });
  const refused = await wrong.write();
  assert.equal(refused.code, 3);
  assert.match(refused.result.why, /^codex: the author changed files that were there: lib\/sum\.mjs; claude-other: the author wrote outside a test path: lib\/helper\.mjs; claude-same: the author changed files that were there: ci\/test\/old\.test\.mjs$/);

  const unset = setup({ codex: [{ files: { 'ci/test/bug-1748.test.mjs': FAILS } }] });
  const none = await unset.write({ env: { ...unset.env, RT_TEST_ONE: 'none' } });
  assert.deepEqual([none.code, none.result.why], [3, 'RT_TEST_ONE=none in the environment: no locked test can be run']);
});

// protects: a control-arm or opted-out car given a locked test, or one written over a tree the developer already shaped
test('[1748-77f4cb] only the locked arm is written for, and only on the clean tree the car was cut from', async () => {
  for (const [body, car, arm] of [[BODY, 1749, 'control'], [BODY.replace('**Bug fix:** yes', '**Bug fix:** no'), CAR, 'not a bug fix'], [`${BODY.split('\n\n')[0]}\n**Locked test:** none: a prompt wording only\n\nThe bug.`, CAR, 'none: a prompt wording only']]) {
    const s = setup({}, { body, car });
    const { code, result } = await s.write();
    assert.deepEqual([code, result.state], [3, 'skipped'], arm);
    assert.ok(result.why.includes(`(${arm})`), result.why);
  }
  const dirty = setup({});
  fs.writeFileSync(path.join(dirty.worktree, 'lib', 'sum.mjs'), 'export const sum = (a, b) => a + b;\n');
  assert.deepEqual((await dirty.write()).result.why, 'the worktree is not clean: the test is written against the tree the car was cut from');
  const unknown = setup({});
  assert.match((await unknown.write({ model: null })).result.why, /the developer's model is not known/);
  const first = setup({});
  fs.writeFileSync(path.join(first.worktree, 'lib', 'sum.mjs'), 'export const sum = (a, b) => a + b;\n');
  git(first.worktree, 'commit', '-q', '-am', 'fix(#1748): the developer first');
  const after = await first.write();
  assert.deepEqual([after.code, after.result.state, first.calls.writes], [3, 'none', []], 'a developer who started first gets no test, and no none row the queue would pass');

  const bare = setup({ codex: [{ files: { 'ci/test/bug-1748.test.mjs': PASSES } }], 'claude-other': [{ files: { 'ci/test/bug-1748.test.mjs': FAILS } }] }, { ignore: '' });
  const lane = path.join(bare.worktree, 'node_modules', '.lane', 'turn-0.locked-test.log');
  fs.mkdirSync(path.dirname(lane), { recursive: true });
  fs.writeFileSync(lane, 'the lane log\n');
  const kept = await bare.write();
  assert.deepEqual([kept.code, kept.result.by, kept.result.files], [0, 'claude-other', ['ci/test/bug-1748.test.mjs']], "S3: the lane's own files are none of the tree's or the author's");
  assert.equal(fs.readFileSync(lane, 'utf8'), 'the lane log\n', 'and survive a refused answer');
});

const FAKE_CODEX = `#!/usr/bin/env node
const fs = require('node:fs');
fs.readFileSync(0, 'utf8');
const a = process.argv.slice(2);
fs.writeFileSync(process.env.RT_FAKE_SEEN, JSON.stringify({ args: a, keys: Object.keys(process.env).filter((k) => /KEY|TOKEN/.test(k)) }));
if (process.env.RT_FAKE_LIMIT) { console.log(JSON.stringify({ type: 'turn.failed', error: { code: 'usage_limit_reached' } })); process.exit(1); }
fs.mkdirSync(a[a.indexOf('-C') + 1] + '/ci/test', { recursive: true });
fs.writeFileSync(a[a.indexOf('-C') + 1] + '/ci/test/bug-1748.test.mjs', process.env.RT_FAKE_TEST);
console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1000, cached_input_tokens: 600, output_tokens: 50 } }));
console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: '{"answer":"locked","why":null}' } }));
`;
const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require('node:fs');
fs.readFileSync(0, 'utf8');
fs.writeFileSync('../seen.json', JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), keys: Object.keys(process.env).filter((k) => /^RT_FAKE|KEY/.test(k)) }));
fs.mkdirSync('ci/test', { recursive: true });
fs.writeFileSync('ci/test/bug-1748.test.mjs', ${JSON.stringify(FAILS)});
console.log(JSON.stringify({ result: 'Written.\\n\\n\`\`\`json\\n{"answer":"locked","why":null}\\n\`\`\`', usage: { input_tokens: 10, cache_read_input_tokens: 900, cache_creation_input_tokens: 90, output_tokens: 40 }, total_cost_usd: 0.25, modelUsage: { 'claude-sonnet-5-6': { outputTokens: 40 } } }));
`;

// protects: an author's run on Codex or Claude read wrong: its answer, its tokens, its model, a plan limit read as an answer, or a token passed to Codex
test('[1748-77f4cb] Codex and Claude authors: their answer, tokens, cost and model read from their own output, the plan limit a refusal', async () => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1748-bin-'));
  for (const [name, text] of [['codex', FAKE_CODEX], ['claude', FAKE_CLAUDE]]) fs.writeFileSync(path.join(bin, name), text, { mode: 0o755 });
  const s = setup({});
  const env = { ...s.env, PATH: `${bin}:${process.env.PATH}`, RT_FAKE_SEEN: path.join(s.dir, 'seen.json'), RT_FAKE_TEST: FAILS, OPENAI_API_KEY: 'sk-never-passed' };
  const login = () => ({ login: { kind: 'chatgpt', billing: 'subscription' }, skip: null });
  const seen = () => JSON.parse(fs.readFileSync(env.RT_FAKE_SEEN, 'utf8'));

  const codex = await writeTest({ car: CAR, train: 1751, base: BASE, model: 'claude-opus-5-5', worktree: s.worktree, env }, { ...s.deps, login });
  assert.deepEqual([codex.code, codex.result.by, codex.result.model], [0, 'codex', 'gpt-6.1-sol']);
  assert.match(String(codex.result.author), /^codex:[0-9a-f-]{36}$/);
  assert.deepEqual(seen().args.slice(0, 4), ['exec', '-s', 'workspace-write', '-C']);
  assert.ok(seen().args.includes('model_reasoning_effort="high"'));
  assert.deepEqual(seen().keys, [], 'Codex is given no key and no token');
  const [row] = s.calls.writes[0].locked_tests;
  assert.deepEqual([row.harness, row.tokens_input, row.tokens_cached, row.tokens_output, row.billing], ['codex', 1000, 600, 50, 'subscription']);

  const other = setup({});
  const limited = { ...env, RT_FAKE_LIMIT: '1', RT_TEST_AUTHORS: 'codex,claude-other' };
  const claude = await writeTest({ car: CAR, train: 1751, base: BASE, model: 'claude-opus-5-5', worktree: other.worktree, env: limited }, { ...other.deps, login });
  assert.deepEqual([claude.code, claude.result.by, claude.result.model, claude.result.tried], [0, 'claude-other', 'claude-sonnet-5-6', ["codex: the plan's usage limit"]], JSON.stringify(claude.result));
  const ran = JSON.parse(fs.readFileSync(path.join(other.dir, 'seen.json'), 'utf8'));
  assert.deepEqual(['--model', '--effort', '--permission-mode', '--tools'].map((f) => ran.args[ran.args.indexOf(f) + 1]), ['claude-sonnet-5-6', 'high', 'acceptEdits', 'Read,Grep,Glob,Write,Bash']);
  assert.ok(ran.args.includes('--no-session-persistence') && ran.args.includes('--restricted'));
  assert.equal(fs.realpathSync(ran.cwd), fs.realpathSync(other.worktree));
  assert.deepEqual(ran.keys, [], "Claude's environment is built from nothing, as a reviewer's");
  const [claudeRow] = other.calls.writes[0].locked_tests;
  assert.deepEqual([claudeRow.harness, claudeRow.author, claudeRow.tokens_input, claudeRow.tokens_cached, claudeRow.tokens_output, claudeRow.cost_usd], ['claude-code', claude.result.author, 1000, 900, 40, 0.25]);
  assert.match(String(claudeRow.author), /^claude-code:[0-9a-f-]{36}$/);

  const boxed = setup({});
  const line = "Codex's sandbox is refused (bwrap: loopback: Failed RTM_NEWADDR); give /usr/bin/bwrap an AppArmor userns profile (doctor.mjs prints it), then sudo apparmor_parser -r /etc/apparmor.d/bwrap";
  const sandbox = () => ({ state: 'refused', refusal: 'bwrap: loopback: Failed RTM_NEWADDR', line });
  const next = await writeTest({ car: CAR, train: 1751, base: BASE, model: 'claude-opus-5-5', worktree: boxed.worktree, env: { ...env, RT_TEST_AUTHORS: 'codex,claude-other' } }, { ...boxed.deps, login, sandbox });
  // protects: [2099-01ed0c] a Codex test author run on a refused sandbox, or skipped with no word of why
  assert.deepEqual([next.code, next.result.by, next.result.tried], [0, 'claude-other', [`codex: ${line}`]], JSON.stringify(next.result));

  const onCodex = setup({});
  const skipped = await writeTest({ car: CAR, train: 1751, base: BASE, model: 'gpt-6.1-sol', worktree: onCodex.worktree, env: { ...limited, RT_TEST_AUTHORS: 'claude-same' } }, onCodex.deps);
  assert.deepEqual([skipped.code, skipped.result.why], [3, "claude-same: the developer's model gpt-6.1-sol is not Claude's"]);
});

// protects: a locked car whose developer turn starts before the test, is never told its locked files, or may edit them
test('lane-exec runs the author after the developer\'s authorship and before turn 1, hands every turn the locked files, and refuses a change to one', async () => {
  const s = setup({ codex: [{ files: { 'ci/test/bug-1748.test.mjs': FAILS } }] });
  fs.rmSync(s.worktree, { recursive: true, force: true });
  git(s.repo, 'worktree', 'prune');
  git(s.repo, 'branch', '-D', 'fix/1748-the-bug');
  const order = [];
  const turnScript = path.join(s.dir, 'turn.mjs');
  fs.writeFileSync(turnScript, "import fs from 'node:fs';\nconst [turn, answer] = process.argv.slice(2);\nfs.readFileSync(0, 'utf8');\nfs.writeFileSync(turn.replace(/json$/, 'seen'), fs.readFileSync(turn, 'utf8'));\nfs.writeFileSync('ci/test/bug-1748.test.mjs', 'loosened');\nfs.writeFileSync(answer, '```json\\n{\"status\":\"done\",\"commit\":\"fix(#1748): x\",\"summary\":\"\",\"fixed\":[],\"refused\":[],\"block\":null}\\n```\\n');\n");
  const steps = {
    install: () => {},
    author: (car, execution) => order.push(['developer', execution]),
    lockedTest: async (o) => {
      order.push(['locked', git(o.worktree, 'rev-parse', 'HEAD') === git(o.worktree, 'rev-parse', BASE)]);
      const { code, result } = await writeTest({ ...o, command: path.join(s.dir, 'stand-in.mjs'), env: s.env }, s.deps);
      return lockOf(code, JSON.stringify(result));
    },
    handBack: () => 'handed back',
  };
  const printed = [];
  const argv = ['--car', String(CAR), '--train', '1751', '--base', BASE, '--executor', 'command', '--command', turnScript, '--worktree', s.worktree, '--branch', 'fix/1748-the-bug', '--execution', DEVELOPER, '--verifier-model', 'claude-sonnet-5-5', '--model', 'claude-opus-5-5', '--turns', '2'];
  const code = await laneMain(argv, { env: s.env, repo: s.repo, steps, issue: s.deps.issue, out: (t) => printed.push(t), write: async () => ({ ok: true }), rates: {} });
  const result = JSON.parse(printed.join(''));
  assert.equal(code, 2);
  assert.deepEqual(order, [['developer', DEVELOPER], ['locked', true]]);
  const turn = JSON.parse(fs.readFileSync(laneFile(s.worktree, 1, 'seen'), 'utf8'));
  assert.deepEqual(turn.locked, ['ci/test/bug-1748.test.mjs']);
  assert.match(result.block, /^a check refused the change twice: the change touches the car's locked test \(ci\/test\/bug-1748\.test\.mjs\)/);
  assert.equal(git(s.worktree, 'log', '-1', '--format=%s'), 'test(#1748): reproduce The sum is off by one', 'the locked file never committed changed');

  const before = { head: `fix/1748-the-bug ${git(s.worktree, 'rev-parse', 'HEAD')}`, primary: primaryPrint(s.repo) };
  fs.writeFileSync(path.join(s.worktree, 'lib', 'sum.mjs'), 'export const sum = (a, b) => a + b;\n');
  fs.mkdirSync(path.join(s.worktree, 'changelog.d'), { recursive: true });
  fs.writeFileSync(path.join(s.worktree, 'changelog.d', '1748.md'), '**Change:** fix\n\n- the sum\n');
  fs.writeFileSync(path.join(s.worktree, 'ci', 'test', 'bug-1748.test.mjs'), FAILS);
  assert.equal(diffRefusal({ worktree: s.worktree, repo: s.repo, before, base: BASE, car: CAR, labels: ['enhancement'], locked: ['ci/test/bug-1748.test.mjs'] }), null, 'the locked files, committed on the branch, are no change of the turn\'s');
});
