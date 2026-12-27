#!/usr/bin/env node
// @ts-check
//   node rational-trains/train/locked-tests.mjs write --car <n> --train <issue> --base origin/train/<V> [--model <the developer's model>]
//        [--worktree <dir>] [--out <file>] [--command <stand-in author script>]
//   node rational-trains/train/locked-tests.mjs check --car <n> --train <issue> [--worktree <dir>]
//   node rational-trains/train/locked-tests.mjs flag --car <n> --why "<what is wrong>" [--train <issue>] [--finding <id>] [--pr <n>]
//        [--worktree <dir>] [--out <file>] [--command <stand-in author script>]
//   node rational-trains/train/locked-tests.mjs ruling --car <n> --train <issue> --commit <sha> --ruling <link> --owner <login>
//        [--pr <n>] [--worktree <dir>] [--out <file>]
// write: exit 0 a test is locked, 3 none (not the locked arm, or no author's test failed: the car goes on unlocked), 2
// refused to start or its answer not recorded (unrecorded, #1797), 64 usage; stdout the result as JSON
// (docs/designs/locked-tests.md §2, #1748). check: the release queue's lock on HEAD, exit 1 where it would hold the car
// (§3, #1741). flag: exit 0 its author revised or kept the test, 3 no answer (the test stands), 4 a third flag (the car
// is blocked), 2 refused or unrecorded, 64 usage; stdout JSON (§4, #1742). ruling: the conductor's, on the owner's word:
// exit 0 recorded, 2 refused or unrecorded, 64 usage; stdout JSON (§4, #2090).
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { childEnv, runClaude } from '../cloud-reviewer/claude-pr.mjs';
import { CODEX_MODEL, costSaid, limitOf, planLogin, readEvents, readRates, scrubPosted } from '../cloud-reviewer/codex-train.mjs';
import { codeBlock, inlineCode } from '../cloud-reviewer/lib/comment.mjs';
import { sandboxVerdict } from '../cloud-reviewer/lib/codex-sandbox.mjs';
import { couldBeSame } from '../cloud-reviewer/lib/ladder.mjs';
import { isMain, runMain } from '../lib/main.mjs';
import { scrub } from '../cloud-reviewer/lib/scrub.mjs';
import { modelOfRun } from '../cloud-reviewer/verify-findings.mjs';
import { linkModules } from '../ci/link-modules.mjs';
import { identity } from '../lib/code-host/github/owners.mjs';
import { config } from '../lib/config.mjs';
import { authorsOf, executionOf, recordAuthor, testAuthors } from '../lib/execution-identity.mjs';
import { fenceFor } from '../lib/issue-guard.mjs';
import { layWorktree } from '../lib/lay-worktree.mjs';
import { prompt } from '../lib/prompts.mjs';
import { isRunnableTest, isTestPath } from '../lib/paths-of-tests.mjs';
import { isModelName, loadSettings } from '../lib/settings.mjs';
import { systemPrefix } from '../lib/system-root.mjs';
import { ghText } from '../quality/gh.mjs';
import { qualityOff, record, recordLate } from '../quality/record.mjs';
import { eventRow } from '../quality/reviews.mjs';
import { codexArgs, executorEnv, issueOf, withoutSecrets } from './lane-exec.mjs';
import { commitProblems, lockedRevisions, OWNER } from './locked-reports.mjs';
import { armState, testOne } from './one-test-run.mjs';
import { ownersNow } from './plan-digest.mjs';
import { lockedTestRefusal } from './queue-locked-tests.mjs';
import { armOf, resolve } from './settings.mjs';

const EXIT = Object.freeze({ locked: 0, revised: 0, kept: 0, ruled: 0, none: 3, skipped: 3, unanswered: 3, refused: 2, unrecorded: 2, blocked: 4, usage: 64 });
const NO_HOOKS = ['-c', 'core.hooksPath=/dev/null'];
const RUN_MS = 15 * 60_000;
// Under lane-run.mjs's 45-minute ceiling, so the none row is written before the step is stopped.
const BUDGET_MS = 40 * 60_000;
const CLAUDE_TOOLS = ['Read', 'Grep', 'Glob', 'Write', 'Bash'];
// Every file is locked; only a test a runner takes alone is run, so a fixture beside it is held and never run (rt#2412).
const NO_RUNNABLE = 'no file of it is a test a runner takes alone (a fixture folder or data is never run): a fixture is locked with a test, never instead of one';

/** @typedef {import('../lib/execution-identity.mjs').TestAuthor} Author */
/** @typedef {{ input: number | null, cached: number | null, output: number | null }} Tokens */
/** @typedef {{ answer: { answer: 'locked' | 'none' | 'revise' | 'keep', why: string | null } | null, error: string | null, execution: string, model: string | null, seconds: number, tokens: Tokens, cost: number | null, billing: string, idle?: boolean }} Ran  idle: it reached no model, so its unknown cost is nothing spent */

/** @param {string} dir @returns {(args: string[]) => string} */
const gitIn = (dir) => (args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 });
const firstLine = (/** @type {unknown} */ e) => String(/** @type {Error} */ (e)?.message ?? e).split('\n')[0].slice(0, 300);

/** The last fenced block, else the whole message, as the author's answer. @param {string | null | undefined} text */
function parseAnswer(text) {
  const raw = String(text ?? '').trim();
  const block = [...raw.matchAll(/```[a-z]*\n([\s\S]*?)\n```/g)].at(-1)?.[1] ?? raw;
  try {
    const a = JSON.parse(block);
    if (['locked', 'none', 'revise', 'keep'].includes(a?.answer)) return { answer: a.answer, why: typeof a.why === 'string' && a.why.trim() ? a.why.trim() : null };
  } catch {}
  return null;
}

// The lane's own files (lane-exec.mjs laneFile), which a product that ignores no node_modules/ shows untracked (S3).
const LANE = 'node_modules/.lane';
const OUTSIDE_LANE = ['--', '.', `:(exclude)${LANE}`];

/** @param {(args: string[]) => string} git */
const isClean = (git) => !git(['status', '--porcelain', '--untracked-files=all', ...OUTSIDE_LANE]).trim();

/**
 * A branch with commits of its own over `base`: the files of its locked-test commit (its Locked-Test-Author trailer),
 * none where it has no such commit; null for a branch with none, where a write may start (#1748 S2).
 * @param {(args: string[]) => string} git @param {string} base @returns {{ commit: string | null, files: string[] } | null}
 */
function lockOnBranch(git, base) {
  if (git(['rev-list', '--count', `${base}..HEAD`]).trim() === '0') return null;
  // A revision's commit carries the trailer too (#1742): the lock is every such commit's files, the newest commit named.
  const commits = git(['log', '--format=%H', '--grep=^Locked-Test-Author: ', `${base}..HEAD`]).split('\n').filter(Boolean);
  const files = commits.flatMap((c) => git(['-c', 'core.quotePath=false', 'diff-tree', '--no-commit-id', '--name-only', '-r', c]).split('\n').filter(Boolean));
  return { commit: commits[0] ?? null, files: [...new Set(files)].sort() };
}

/**
 * The author's change: new files under test paths and, at a revision, edits to the locked files, nothing else (§4).
 * @param {(args: string[]) => string} git @param {string} head @param {string[]} [locked]
 */
function authorChange(git, head, locked = []) {
  if (git(['rev-parse', 'HEAD']).trim() !== head) return { refused: 'the author moved HEAD: it commits nothing' };
  const entries = git(['-c', 'core.quotePath=false', 'status', '--porcelain', '-z', '--untracked-files=all', '--no-renames', ...OUTSIDE_LANE]).split('\0').filter(Boolean);
  const isNew = (/** @type {string} */ l) => /^(\?\?|A[ M])/.test(l);
  const added = entries.filter(isNew).map((l) => l.slice(3));
  const edited = entries.filter((l) => !isNew(l));
  const touched = edited.filter((l) => !locked.includes(l.slice(3)) || l.slice(0, 2).includes('D')).map((l) => l.slice(3));
  if (touched.length) return { refused: `the author changed files that were there${locked.length ? ' outside its lock, or deleted one' : ''}: ${touched.slice(0, 5).join(', ')}` };
  const outside = added.filter((f) => !isTestPath(f));
  if (outside.length) return { refused: `the author wrote outside a test path: ${outside.slice(0, 5).join(', ')}` };
  if (!added.length && !edited.length) return { refused: `the author answered ${locked.length ? 'revise' : 'locked'} and wrote no file` };
  return { files: [...new Set([...locked, ...added])].sort() };
}

/** @param {(args: string[]) => string} git @param {string} head */
const reset = (git, head) => {
  git(['reset', '-q', '--hard', head]);
  git(['clean', '-fdq', '-e', LANE]);
};

/** @param {string} session @param {string} model @param {string} effort */
const claudeArgs = (session, model, effort) => ['-p', '--session-id', session, '--model', model, '--effort', effort, '--safe-mode', '--restricted', '--tools', CLAUDE_TOOLS.join(','), '--allowedTools', CLAUDE_TOOLS.join(','), '--permission-mode', 'acceptEdits', '--strict-mcp-config', '--no-session-persistence', '--output-format', 'json'];

const NO_TOKENS = Object.freeze({ input: null, cached: null, output: null });

/** @typedef {{ worktree: string, env: NodeJS.ProcessEnv, command: string | null, timeoutMs: number, rates: object | null }} Runner */

const idleIf = (/** @type {unknown} */ yes) => (yes ? { idle: true } : {});
/** The CLI did not start, or the plan's limit refused it before any work. @param {{ pid?: number, stdout?: string | null }} run @param {unknown} limited */
const reachedNone = (run, limited) => !run.pid || (Boolean(limited) && !String(run.stdout).includes('"item.completed"'));

/** Codex on the plan, or the tests' stand-in (`node <script> <answer file> <author>`), the prompt on stdin. @param {Author} who @param {string} text @param {Runner & { answer: string }} c @returns {Omit<Ran, 'seconds'>} */
function spawnAuthor(who, text, { worktree, env, command, timeoutMs, rates, answer }) {
  const execution = `${command ? 'command' : 'codex'}:${randomUUID()}`;
  const model = command ? who.model : who.model ?? CODEX_MODEL;
  const [cmd, args] = command ? [process.execPath, [command, answer, who.author]] : ['codex', codexArgs({ worktree, answer, model: String(model), effort: who.effort })];
  const run = spawnSync(cmd, args, { cwd: worktree, input: text, env: executorEnv(env, { execution, model }), encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 << 20 });
  const events = readEvents(run.stdout ?? '');
  const tokens = events.usage.input || events.usage.output ? { input: events.usage.input, cached: events.usage.cached, output: events.usage.output } : NO_TOKENS;
  const said = parseAnswer((fs.existsSync(answer) ? fs.readFileSync(answer, 'utf8') : '') || events.last);
  const limited = limitOf(run.stdout);
  const error = limited ? "the plan's usage limit" : said ? null : run.error ? `it did not run (${run.error.message})` : `no answer (exit ${run.status})`;
  const cost = command ? null : costSaid(`the ${who.author} test author`, run.stdout ?? '', { model: String(model), rates, env });
  return { answer: error ? null : said, error, execution, model, tokens, cost, billing: command ? 'none' : 'subscription', ...idleIf(reachedNone(run, limited)) };
}

/** @param {any} u a Claude result's usage @returns {Tokens} */
const claudeTokens = (u) => (u ? { input: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), cached: u.cache_read_input_tokens ?? 0, output: u.output_tokens ?? 0 } : NO_TOKENS);

/**
 * A Claude session's answer, usage, model and price from its JSON result, or why it gave none.
 * @param {{ stdout?: string, error?: string | null, signal?: string | null, code?: number | null }} run @param {string} model @param {string} session
 * @returns {Omit<Ran, 'seconds'>}
 */
export function claudeResult(run, model, session) {
  /** @type {any} */
  let out = null;
  try {
    out = JSON.parse(String(run.stdout));
  } catch {}
  const said = out && !out.is_error ? parseAnswer(out.result) : null;
  const error = said ? null : out?.is_error ? `the session failed: ${firstLine(out.result)}` : `no answer (${run.error ?? run.signal ?? `exit ${run.code}`})`;
  return { answer: said, error, execution: `claude-code:${session}`, model: modelOfRun(out, model), tokens: claudeTokens(out?.usage), cost: Number.isFinite(out?.total_cost_usd) ? out.total_cost_usd : null, billing: 'subscription', ...idleIf(run.error) };
}

/** A fresh Claude session. @param {Author} who @param {string} text @param {Runner} c @param {typeof runClaude} [run] @returns {Promise<Omit<Ran, 'seconds'>>} */
export async function claudeAuthor(who, text, { worktree, env, timeoutMs }, run = runClaude) {
  const session = randomUUID();
  const model = String(who.model);
  return claudeResult(await run(text, { reviewer: 'sonnet', cwd: worktree, args: claudeArgs(session, model, who.effort), env: childEnv('sonnet', env), timeoutMs }), model, session);
}

/** One author's run in the worktree, its answer file outside it. @param {Author} who @param {string} text @param {Runner} c @returns {Promise<Ran>} */
async function runAuthor(who, text, c) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-locked-test-'));
  const started = Date.now();
  try {
    const ran = c.command || who.harness === 'codex' ? spawnAuthor(who, text, { ...c, answer: path.join(dir, 'answer.md') }) : await claudeAuthor(who, text, c);
    return { ...ran, seconds: Math.round((Date.now() - started) / 1000) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The tool's checks on one answer: its diff, then each new test file alone at the car's base, which must fail there.
 * @param {Ran} ran @param {{ git: (args: string[]) => string, head: string, one: (file: string) => ReturnType<typeof testOne> }} c
 * @returns {{ files: string[] } | { why: string, tail?: string, declined?: boolean }} declined: the author answered none
 */
function judged(ran, { git, head, one }) {
  if (!ran.answer) return { why: String(ran.error) };
  if (ran.answer.answer !== 'locked') return { why: `${ran.answer.answer}: ${ran.answer.why ?? 'no why given'}`, declined: ran.answer.answer === 'none' };
  const change = authorChange(git, head);
  if (!change.files) return { why: String(change.refused) };
  const run = change.files.filter(isRunnableTest);
  if (!run.length) return { why: `the author's files: ${NO_RUNNABLE}` };
  const runs = run.map((f) => one(f));
  const passed = runs.find((r) => r.verdict === 'passed');
  if (passed) return { why: `${passed.file} passes on the car's base: it shows no bug` };
  const broken = runs.find((r) => r.verdict === 'broken');
  return broken ? { why: `${broken.file} did not run: ${broken.why.join('; ')}`, tail: broken.tail } : { files: change.files };
}

/** @typedef {{ repo: string, text: string, url: string }} Ruling */
/** @typedef {{ issue: typeof issueOf, run: typeof runAuthor, login: typeof planLogin, sandbox: () => import('../cloud-reviewer/lib/codex-sandbox.mjs').Verdict, one: typeof testOne, author: (car: number, who: NonNullable<ReturnType<typeof executionOf>>) => void, write: typeof record, now: () => number, revisions: (car: number) => ReturnType<typeof lockedRevisions>, comment: (n: number, body: string) => void, ruling: (url: string) => Ruling, developers: typeof authorsOf, repo: () => string }} Deps */
/** @type {Deps} */
const DEPS = {
  issue: issueOf, run: runAuthor, login: planLogin, sandbox: () => sandboxVerdict(), one: testOne, author: (car, who) => void recordAuthor(car, who, { role: 'tester' }), write: (tables) => recordLate(tables, { what: "the locked test's rows" }), now: Date.now,
  revisions: (car) => lockedRevisions(car), comment: (n, body) => void ghText(['issue', 'comment', String(n), '--repo', config().repo, '--body-file', '-'], body),
  ruling: (url) => githubRuling(url), developers: authorsOf, repo: () => config().repo,
};

/** @typedef {{ values: Record<string, string>, git: (args: string[]) => string, head: string, until: number, one: (file: string) => ReturnType<typeof testOne>, runner: Omit<Runner, 'timeoutMs'> }} Writing */
/** @typedef {{ seconds: number, cost: number | null, tokens: Tokens, billing: string, unpriced?: boolean }} Spent  unpriced: a run that reached a model has no known cost, so the total has none (#2594) */

/** Every attempt's run in the answer's figures, an unknown one never a 0 (C2). @returns {Spent} */
const nothingSpent = () => ({ seconds: 0, cost: null, tokens: { ...NO_TOKENS }, billing: 'none' });
const plus = (/** @type {number | null} */ a, /** @type {number | null} */ b) => (b == null ? a : (a ?? 0) + b);
/** @param {Spent} spent @param {Ran} ran */
function addRun(spent, ran) {
  spent.seconds += ran.seconds;
  spent.unpriced ||= ran.cost == null && !ran.idle && ran.billing !== 'none';
  spent.cost = spent.unpriced ? null : plus(spent.cost, ran.cost);
  for (const k of /** @type {const} */ (['input', 'cached', 'output'])) spent.tokens[k] = plus(spent.tokens[k], ran.tokens[k]);
  if (ran.billing !== 'none') spent.billing = ran.billing;
}

/** Why this author cannot run here, or null. @param {Author} who @param {string | null} command @param {Deps} d @returns {string | null} */
function cannotRun(who, command, d) {
  if (who.skip) return who.skip;
  if (who.harness === 'claude-code' && !/^claude-/.test(String(who.model))) return `the developer's model ${who.model} is not Claude's`;
  if (who.harness !== 'codex' || command) return null;
  if (who.effort === 'max') return 'Codex takes no max effort';
  const plan = d.login();
  if (!plan.login) return String(plan.skip);
  const box = d.sandbox();
  return box.state === 'refused' ? String(box.line) : null;
}

/**
 * One author's answer, and one retry with the runner's last lines when its file did not load.
 * @param {Author} who @param {Writing} c @param {Deps} d @param {Spent} spent
 * @returns {Promise<{ ran: Ran, files: string[] } | { why: string, stop?: boolean, declined?: boolean }>}
 */
async function byAuthor(who, c, d, spent) {
  let retry = '';
  for (let pass = 1; ; pass++) {
    const left = c.until - d.now();
    if (left <= 0) return { why: 'out of time', stop: true };
    const ran = await d.run(who, prompt('locked-test/write', { ...c.values, retry }), { ...c.runner, timeoutMs: Math.min(RUN_MS, left) });
    addRun(spent, ran);
    const got = judged(ran, c);
    if ('files' in got) return { ran, files: got.files };
    reset(c.git, c.head);
    if (!got.tail || pass === 2) return { why: got.tail ? 'none: the test did not run' : got.why, declined: got.declined };
    retry = `Your last answer's test did not run, so it reproduced nothing (${got.why}). Mend it; the runner's last lines:\n\`\`\`\n${scrub(got.tail)}\n\`\`\``;
  }
}

/** Each author in RT_TEST_AUTHORS' order until one's new files fail at the car's base. @param {Author[]} authors @param {Writing} c @param {Deps} d */
async function firstFailing(authors, c, d) {
  /** @type {string[]} */
  const tried = [];
  const spent = nothingSpent();
  let declined = false;
  for (const who of authors) {
    const skip = cannotRun(who, c.runner.command, d);
    const got = skip ? { why: skip } : await byAuthor(who, c, d, spent);
    if ('files' in got) return { who, ran: got.ran, files: got.files, tried, spent };
    tried.push(`${who.author}: ${got.why}`);
    if ('declined' in got && got.declined) declined = true;
    if ('stop' in got) break;
  }
  return { tried, spent, cause: declined ? 'author_none' : 'not_reproduced' };
}

/** @param {(args: string[]) => string} git @param {string} commit @param {string[]} files @returns {Map<string, string>} */
const blobsAt = (git, commit, files) => new Map(git(['-c', 'core.quotePath=false', 'ls-tree', commit, '--', ...files]).split('\n').filter(Boolean).map((l) => [l.split('\t')[1], l.split('\t')[0].split(' ')[2]]));

/** What kept the lock's rows out, else null: record() returns it and never throws, and writes its tables in turn (#1797 L9, S2). @param {Deps} d @param {Parameters<typeof record>[0]} tables */
async function unwritten(d, tables) {
  const done = await d.write(tables);
  return done?.ok === false && !done.written?.locked_tests ? String(done.error ?? 'not written') : null;
}

/** @param {(args: string[]) => string} git @param {string | null} older @param {string} commit */
function isAncestor(git, older, commit) {
  if (!older) return false;
  try {
    git(['merge-base', '--is-ancestor', older, commit]);
    return true;
  } catch {
    return false;
  }
}

const notRecorded = (/** @type {string} */ commit, /** @type {string} */ failed) => `the lock ${commit.slice(0, 7)} is committed and not recorded (${failed}): run locked-tests.mjs write again, which records it`;

/** The author its trailers name, and the harness its execution says. @param {(args: string[]) => string} git @param {string} commit */
export function trailersOf(git, commit) {
  const body = git(['log', '-1', '--format=%B', commit]);
  const author = /^Locked-Test-Author: (\S+)$/m.exec(body)?.[1] ?? 'unknown';
  const model = /^Locked-Test-Model: (\S+)$/m.exec(body)?.[1];
  return { author, model: model && model !== 'unknown' ? model : null, harness: /^(codex|claude-code):/.exec(author)?.[1] ?? null };
}

/**
 * A rerun whose newest Locked-Test-Author commit the journal does not hold records it as the next revision, its run's
 * figures unknown: a write or a revise that stopped before its record (#1797).
 * @param {{ d: Deps, car: number, train: number, git: (args: string[]) => string, env: NodeJS.ProcessEnv, commit: string, files: string[] }} c
 * @returns {Promise<{ state: 'locked' | 'refused' | 'unrecorded', more: Record<string, unknown> }>}
 */
async function resumeLock({ d, car, train, git, env, commit, files }) {
  const more = { files, commit, resumed: true };
  if (qualityOff(env)) return { state: 'locked', more };
  /** @type {Awaited<ReturnType<typeof lockedRevisions>>} */
  let revisions;
  try {
    revisions = await d.revisions(car);
  } catch (error) {
    return { state: 'refused', more: { ...more, why: `the journal could not be read for the lock's record (${firstLine(error)}): run write again` } };
  }
  if (revisions.some((r) => r.commit === commit)) return { state: 'locked', more };
  // An earlier cut of the branch left rows whose commits this one lacks: they number nothing (#1797 S1).
  const prior = revisions.filter((r) => r.state !== 'none' && isAncestor(git, r.commit, commit)).at(-1);
  const revision = (prior?.revision ?? 0) + 1;
  // #2090: a file an owner's ruling added is in no trailer's commit, so the lock in force carries it.
  const locked = [...new Set([...files, ...(prior?.files ?? []).map((f) => f.path)])].sort();
  const { author, model, harness } = trailersOf(git, commit);
  const branch = git(['branch', '--show-current']).trim();
  const blobs = blobsAt(git, commit, locked);
  const stage = revision === 1 ? 'test_written' : 'test_revised';
  const row = { car_issue: car, revision, recorded_at: new Date().toISOString(), source: 'locked-test', train_issue: train, pr: null, state: 'locked', commit, author, author_model: model, harness, reason: 'recorded by a rerun: its own write did not reach the journal' };
  recordTester(d, car, /** @type {Ran} */ ({ execution: author, model }));
  const event = eventRow({ id: `${car}:${stage}:${revision}`, stage, ts: row.recorded_at, car, branch, head: commit, detail: `revision ${revision}: ${locked.length} file(s) by ${author}, recorded by a rerun`, source: 'locked-test' });
  const failed = await unwritten(d, { locked_tests: locked.map((p) => ({ ...row, path: p, blob: blobs.get(p) ?? null })), car_events: [event] });
  return failed ? { state: 'unrecorded', more: { ...more, why: notRecorded(commit, failed) } } : { state: 'locked', more: { ...more, files: locked, recorded: revision } };
}

/**
 * §2's write: the car's locked test, by an author never the developer's session, committed, pushed and recorded.
 * @param {{ car: number, train: number, base: string, model: string | null, worktree: string, command?: string | null, env?: NodeJS.ProcessEnv }} o @param {Partial<Deps>} [deps]
 * @returns {Promise<{ code: number, result: Record<string, unknown> }>}
 */
export async function writeTest({ car, train, base, model, worktree, command = null, env = process.env }, deps = {}) {
  const d = { ...DEPS, ...deps };
  const end = (/** @type {keyof typeof EXIT} */ state, /** @type {Record<string, unknown>} */ more) => ({ code: EXIT[state], result: { car, state, ...more } });
  const git = gitIn(worktree);
  const said = d.issue(car);
  const arm = armOf(car, resolve({ car, carBody: said.body }).marks);
  if (arm !== 'locked') return end('skipped', { why: `#${car} is not in the locked arm (${arm ?? 'not a bug fix'}): it goes on as any car` });
  const prior = lockOnBranch(git, base);
  if (prior?.commit) {
    const again = await resumeLock({ d, car, train, git, env, commit: prior.commit, files: prior.files });
    return end(again.state, again.more);
  }
  if (prior) return end('none', { why: `the branch has commits of its own over ${base} and no locked test: a test is written only before the developer's first commit` });
  if (!isClean(git)) return end('refused', { why: 'the worktree is not clean: the test is written against the tree the car was cut from' });
  const top = git(['rev-parse', '--show-toplevel']).trim();
  const settings = loadSettings({ env, repoRoot: top });
  if (model && !isModelName(model)) return end('refused', { why: `--model takes a model name as the CLI does (claude-opus-5-6), not ${JSON.stringify(model.slice(0, 40))}` });
  /** @type {Author[]} */
  let authors;
  try {
    authors = testAuthors(model, { settings });
  } catch (error) {
    return end('refused', { why: firstLine(error) });
  }
  const head = git(['rev-parse', 'HEAD']).trim();
  const branch = git(['branch', '--show-current']).trim();
  const stamp = { car_issue: car, revision: 1, recorded_at: new Date().toISOString(), source: 'locked-test', train_issue: train, pr: null };
  const test = armState(settings);
  const until = d.now() + BUDGET_MS;
  // The author's file is the author's code: it runs given no credential, as the lane's suite does (S1), and within the budget (C3).
  const one = (/** @type {string} */ f) => d.one(f, { env: withoutSecrets(env), root: top, settings, timeoutMs: Math.max(1000, until - d.now()) });
  const got = test.cause ? { tried: [`${test.said}: no locked test can be run`], spent: nothingSpent(), cause: test.cause } : await firstFailing(authors, {
    values: { car: String(car), worktree, rt: systemPrefix(), issue: said.text, testOne: String(settings.get('testOne')).split(' ').slice(1).join(' ') },
    git, head, until, one, runner: { worktree, env, command, rates: readRates() },
  }, d);
  const figures = figuresOf(got.spent);
  if (!got.files || !got.ran || !got.who) {
    const reason = scrub(got.tried.join('; ')).slice(0, 1000);
    const failed = await unwritten(d, { locked_tests: [{ ...stamp, path: null, state: 'none', none_cause: got.cause, reason, ...figures }] });
    return failed ? end('unrecorded', { why: `the none answer was not recorded (${failed}): run write again` }) : end('none', { why: reason });
  }
  const { ran, files, who } = got;
  const { commit, pushed } = commitLock(git, { files, subject: `test(#${car}): reproduce ${said.title}`, ran, branch });
  recordTester(d, car, ran);
  const blobs = blobsAt(git, commit, files);
  const run = { author: ran.execution, author_model: ran.model, harness: command ? null : who.harness, ...figures };
  const event = eventRow({ id: `${car}:test_written:1`, stage: 'test_written', ts: new Date().toISOString(), car, branch, head: commit, detail: `revision 1: ${files.length} file(s) by ${ran.execution}`, source: 'locked-test' });
  const failed = await unwritten(d, { locked_tests: files.map((p) => ({ ...stamp, path: p, state: 'locked', none_cause: null, commit, blob: blobs.get(p) ?? null, ...run })), car_events: [event] });
  if (failed) return end('unrecorded', { files, commit, pushed, why: notRecorded(commit, failed) });
  return end('locked', { files, commit, author: ran.execution, model: ran.model, by: who.author, tried: got.tried, pushed });
}

// BigQuery's NUMERIC refuses a cost past nine decimal places, which a float's noise reaches (#2521).
export const journalCost = (/** @type {number | null} */ cost) => (cost == null ? null : Math.round(cost * 1e9) / 1e9);
/** @param {Spent} spent */
export const figuresOf = (spent) => ({ seconds: spent.seconds, tokens_input: spent.tokens.input, tokens_cached: spent.tokens.cached, tokens_output: spent.tokens.output, cost_usd: journalCost(spent.cost), billing: spent.billing });

/** The author's files committed with its trailers, and pushed; a failed push is said. @param {(args: string[]) => string} git @param {{ files: string[], subject: string, ran: Ran, branch: string }} c */
function commitLock(git, { files, subject, ran, branch }) {
  git(['add', '--', ...files]);
  git([...NO_HOOKS, 'commit', '-q', '-m', subject, '-m', `Locked-Test-Author: ${ran.execution}\nLocked-Test-Model: ${ran.model ?? 'unknown'}`]);
  const commit = git(['rev-parse', 'HEAD']).trim();
  try {
    git([...NO_HOOKS, 'push', '-q', '-u', 'origin', branch]);
    return { commit, pushed: true };
  } catch (error) {
    process.stderr.write(`locked-test: the push failed (${firstLine(error)}): the lane's next push carries the commit\n`);
    return { commit, pushed: false };
  }
}

/** @param {Deps} d @param {number} car @param {Ran} ran */
const recordTester = (d, car, ran) => d.author(car, /** @type {NonNullable<ReturnType<typeof executionOf>>} */ (executionOf({ env: { RT_EXECUTION: ran.execution, ...(ran.model ? { RT_EXECUTION_MODEL: ran.model } : {}) } })));

const FLAGS_ANSWERED = 2;
const CONTESTED = 'locked test contested three times';

/** @typedef {Awaited<ReturnType<typeof lockedRevisions>>[number]} Revision */

/** The harness of the revision in force, started again in a fresh session (§4): Claude on its model, Codex on the settings'. @param {Revision} lock @param {string | null} command @param {ReturnType<typeof loadSettings>} settings @returns {Author | { why: string }} */
function authorOfLock(lock, command, settings) {
  const effort = String(settings.get('testAuthorEffort'));
  const codexModel = settings.get('testAuthorCodexModel') ?? CODEX_MODEL;
  if (command || lock.harness === 'codex') return { author: lock.harness ?? 'author', harness: lock.harness === 'claude-code' ? 'claude-code' : 'codex', model: command ? lock.model : codexModel, effort };
  if (lock.harness === 'claude-code' && /^claude-/.test(String(lock.model))) return { author: 'claude', harness: 'claude-code', model: String(lock.model), effort };
  return { why: `revision ${lock.revision} names no harness and Claude model to start again (${lock.harness ?? 'no harness'}, ${lock.model ?? 'no model'})` };
}

/** @typedef {{ dir: string, git: (args: string[]) => string, head: string, drop: () => void }} OwnTree */

/** Every link under `dir` removed, none followed. @param {string} dir */
function unlinkAll(dir) {
  for (const e of fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []) {
    if (e.isSymbolicLink()) fs.unlinkSync(path.join(dir, e.name));
    else if (e.isDirectory()) unlinkAll(path.join(dir, e.name));
  }
}

/**
 * The revising author's tree: the car's base with the lock in force laid over it, a repository of its own, so no ref or
 * commit of the developer's fix is in it (#1825, the independence rule).
 * @param {{ git: (args: string[]) => string, base: string, top: string, files: string[] }} c @returns {OwnTree}
 */
function authorTree({ git, base, top, files }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-locked-revise-'));
  const own = gitIn(dir);
  /** @type {string[]} */
  let placed = [];
  const drop = () => {
    try {
      // The links go first, so the removal never reaches the car's own node_modules.
      for (const rel of placed) unlinkAll(path.join(dir, rel));
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (error) {
      process.stderr.write(`locked-test: the author's tree ${dir} was not removed (${firstLine(error)})\n`);
    }
  };
  try {
    own(['init', '-q']);
    const index = path.join(dir, '.git', 'base-index');
    const env = { ...process.env, GIT_INDEX_FILE: index };
    execFileSync('git', ['-C', top, 'read-tree', base], { env, stdio: 'ignore' });
    execFileSync('git', ['-C', top, 'checkout-index', '-a', '-f', `--prefix=${dir}${path.sep}`], { env, stdio: 'ignore' });
    fs.rmSync(index);
    layWorktree(dir);
    for (const f of files) {
      fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      fs.copyFileSync(path.join(top, f), path.join(dir, f));
    }
    // A workspace package resolves to the base's copy here, never the car's fix (#1913).
    placed = linkModules(top, dir, { checkout: true });
    fs.mkdirSync(path.join(dir, '.git', 'info'), { recursive: true });
    fs.appendFileSync(path.join(dir, '.git', 'info', 'exclude'), `\n${placed.map((rel) => `/${rel.split(path.sep).join('/')}\n`).join('')}`);
    own(['add', '-A']);
    own([...NO_HOOKS, '-c', 'user.name=locked-test', '-c', 'user.email=locked-test@localhost', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', "the car's base and its locked tests"]);
    return { dir, git: own, head: own(['rev-parse', 'HEAD']).trim(), drop };
  } catch (error) {
    drop();
    throw error;
  }
}

/**
 * keep leaves the author's tree as it was; revise edits locked files or adds test files there, which are copied into the
 * car's tree, each run at the head, then failing at the base (the author's tree).
 * @param {Ran} ran @param {{ git: (args: string[]) => string, top: string, locked: string[], own: OwnTree, one: (file: string, root?: string) => ReturnType<typeof testOne> }} c
 * @returns {{ kept: true } | { files: string[] } | { why: string }}
 */
function judgedRevision(ran, { git, top, locked, own, one }) {
  if (!ran.answer) return { why: String(ran.error) };
  if (ran.answer.answer === 'keep') return isClean(own.git) && own.git(['rev-parse', 'HEAD']).trim() === own.head ? { kept: true } : { why: 'the author answered keep and changed the tree' };
  if (ran.answer.answer !== 'revise') return { why: `the author answered ${ran.answer.answer}, not revise or keep` };
  const change = authorChange(own.git, own.head, locked);
  if (!change.files) return { why: String(change.refused) };
  const theirs = change.files.filter((f) => !locked.includes(f) && git(['--literal-pathspecs', 'ls-files', '--', f]).trim());
  if (theirs.length) return { why: `the author's new file is the developer's at the car's head: ${theirs.slice(0, 5).join(', ')}` };
  for (const f of change.files) {
    fs.mkdirSync(path.dirname(path.join(top, f)), { recursive: true });
    fs.copyFileSync(path.join(own.dir, f), path.join(top, f));
  }
  const run = change.files.filter(isRunnableTest);
  if (!run.length) return { why: `the revision's files: ${NO_RUNNABLE}` };
  const broken = run.map((f) => one(f)).find((r) => r.verdict === 'broken');
  if (broken) return { why: `${broken.file} did not run at the car's head: ${broken.why.join('; ')}` };
  const at = run.map((f) => one(f, own.dir));
  const passed = at.find((r) => r.verdict === 'passed');
  const unrun = at.find((r) => r.verdict === 'broken');
  if (passed) return { why: `${passed.file} passes on the car's base: the revision shows no bug` };
  return unrun ? { why: `${unrun.file} did not run at the car's base: ${unrun.why.join('; ')}` } : { files: change.files };
}

/** @param {Deps} d @param {number} n @param {string} body */
function post(d, n, body) {
  try {
    d.comment(n, body);
  } catch (error) {
    process.stderr.write(`locked-test: the comment on #${n} was not posted (${firstLine(error)})\n`);
  }
}

/** @param {{ car: number, flag: number, finding: string | null, said: string, files: string[], blocked: boolean }} f */
function flagComment({ car, flag, finding, said, files, blocked }) {
  const what = `${files.map((p) => inlineCode(p)).join(', ')}${finding ? `, for the finding ${inlineCode(finding)}` : ''}`;
  const lead = blocked
    ? `**⛔ Locked test contested three times (#1742):** #${car} stops at its stage and is handed back blocked. Two flags on ${what} were answered; this third one is the owner's to read with the train's report, and no edit by the developer resolves it.`
    : `**Locked test flagged (#1742):** flag ${flag} of ${FLAGS_ANSWERED} on ${what}, by the car's developer. The test's author answers in a fresh session: it revises the test or keeps it, and the developer never edits it.`;
  return `${lead}\n\n${codeBlock(scrubPosted(said), 4000)}\n`;
}

/**
 * The lock a flag answers, the revision in force, and the car's base, the first write's parent; or why there is none. An
 * owner's ruling is no flag and starts no author (#2090): the count and the author are the answers'.
 * @param {Deps} d @param {number} car @param {(args: string[]) => string} git
 * @returns {Promise<{ lock: Revision, base: string, flag: number, by: Revision } | { why: string }>}
 */
async function flaggable(d, car, git) {
  /** @type {Revision[]} */
  let revisions;
  try {
    revisions = await d.revisions(car);
  } catch (error) {
    return { why: `the locked test could not be read (${firstLine(error)}): nothing was flagged` };
  }
  const lock = revisions.at(-1);
  const first = revisions.find((r) => r.state === 'locked' && r.commit);
  if (!lock || !first || !lock.files.length) return { why: `#${car} has no locked test to flag` };
  if (!isClean(git)) return { why: 'the worktree is not clean: commit your work, then flag' };
  // A revision locks every file of the lock at its commit, so a locked file the developer moved would be locked as theirs.
  const at = blobsAt(git, 'HEAD', lock.files.map((f) => f.path));
  const moved = lock.files.filter((f) => at.get(f.path) !== f.blob).map((f) => f.path);
  if (moved.length) return { why: `a locked file at HEAD is not the record's (${moved.slice(0, 5).join(', ')}): put it back as the author's commit ${String(lock.commit).slice(0, 7)} has it, then flag` };
  const answers = revisions.filter((r) => r.harness !== OWNER);
  try {
    return { lock, base: git(['rev-parse', '--verify', '-q', `${first.commit}^`]).trim(), flag: answers.length, by: answers.at(-1) ?? lock };
  } catch {
    return { why: `the locked test's commit ${String(first.commit).slice(0, 7)} is not in this checkout: nothing was flagged` };
  }
}

/** @param {Author | { why: string }} who @param {import('./one-test-run.mjs').ArmState} test @param {string | null} command @param {Deps} d */
function unanswerable(who, test, command, d) {
  if (test.cause) return `${test.said}: no revision can be run`;
  return 'why' in who ? who.why : cannotRun(who, command, d);
}

/**
 * An attempt no answer came of keeps its run's figures beside the lock, never in it: the lock reads no unanswered row (#1742 C1).
 * @param {{ car: number, train: number | null, pr: number | null, lock: Revision, ran: Ran, harness: string | null, reason: string }} c
 */
function unansweredRow({ car, train, pr, lock, ran, harness, reason }) {
  const spent = nothingSpent();
  addRun(spent, ran);
  return { car_issue: car, revision: lock.revision, path: `unanswered:${ran.execution}`, state: 'unanswered', recorded_at: new Date().toISOString(), source: 'locked-test', train_issue: train, pr, author: ran.execution, author_model: ran.model, harness, reason: scrub(reason).slice(0, 1000), ...figuresOf(spent) };
}

/**
 * An answer recorded as the next revision: a revise committed, pushed and locked file by file, a keep the blobs in force.
 * @param {{ d: Deps, car: number, train: number | null, pr: number | null, lock: Revision, flag: number, ran: Ran, got: { kept: true } | { files: string[] }, harness: string | null, words: string, git: (args: string[]) => string, branch: string, event: (stage: string, detail: string, at?: string) => ReturnType<typeof eventRow> }} c
 */
async function recordAnswer({ d, car, train, pr, lock, flag, ran, got, harness, words, git, branch, event }) {
  const revise = 'files' in got;
  const answer = revise ? 'revise' : 'keep';
  const said = ran.answer?.why ?? 'no why given';
  const revision = lock.revision + 1;
  const spent = nothingSpent();
  addRun(spent, ran);
  const row = { car_issue: car, revision, recorded_at: new Date().toISOString(), source: 'locked-test', train_issue: train, pr, author: ran.execution, author_model: ran.model, harness, reason: scrub(`${words} · ${answer}: ${said}`).slice(0, 1000), ...figuresOf(spent) };
  const made = revise ? commitLock(git, { files: got.files, subject: `test(#${car}): revise the locked test, flag ${flag}`, ran, branch }) : { commit: String(lock.commit), pushed: null };
  const blobs = revise ? blobsAt(git, made.commit, got.files) : new Map(lock.files.map((f) => [f.path, f.blob]));
  const files = [...blobs.keys()].sort();
  recordTester(d, car, ran);
  const failed = await unwritten(d, { locked_tests: files.map((p) => ({ ...row, path: p, state: revise ? 'locked' : 'kept', commit: made.commit, blob: blobs.get(p) ?? null })), car_events: [event(revise ? 'test_revised' : 'test_kept', `revision ${revision}: ${answer} by ${ran.execution}`, revise ? made.commit : undefined)] });
  if (failed) return { state: /** @type {const} */ ('unrecorded'), more: { flag, revision, commit: made.commit, files, why: revise ? notRecorded(made.commit, failed) : `the keep was not recorded (${failed}): flag again` } };
  const lead = revise ? `revised in \`${made.commit.slice(0, 7)}\`` : 'kept';
  post(d, pr ?? car, `**Locked test ${lead} (#1742):** revision ${revision} of #${car}'s locked test answers flag ${flag}, by ${inlineCode(ran.execution)}.\n\n${codeBlock(scrubPosted(said), 4000)}\n`);
  const more = { flag, revision, commit: made.commit, files, author: ran.execution, model: ran.model, why: ran.answer?.why ?? null };
  return { state: revise ? /** @type {const} */ ('revised') : /** @type {const} */ ('kept'), more: made.pushed == null ? more : { ...more, pushed: made.pushed } };
}

/**
 * The revising author run in its own tree at the car's base, its answer judged, the tree removed; or why no tree was made.
 * @param {{ d: Deps, who: Author, git: (args: string[]) => string, base: string, top: string, locked: string[], one: (file: string, root?: string) => ReturnType<typeof testOne>, values: { car: string, issue: string, words: string, testOne: string }, runner: { env: NodeJS.ProcessEnv, command: string | null } }} c
 * @returns {Promise<{ ran: Ran, got: ReturnType<typeof judgedRevision> } | { why: string }>}
 */
async function askAuthor({ d, who, git, base, top, locked, one, values, runner }) {
  /** @type {OwnTree} */
  let own;
  try {
    own = authorTree({ git, base, top, files: locked });
  } catch (error) {
    return { why: `the author's tree at the car's base could not be made: ${firstLine(error)}` };
  }
  const fence = fenceFor(values.words);
  const text = prompt('locked-test/revise', { car: values.car, worktree: own.dir, rt: systemPrefix(), issue: values.issue, files: locked.map((f) => `- ${f}`).join('\n'), flag: `${fence}text\n${values.words}\n${fence}`, testOne: values.testOne.split(' ').slice(1).join(' ') });
  try {
    const ran = await d.run(who, text, { ...runner, worktree: own.dir, rates: readRates(), timeoutMs: RUN_MS });
    try {
      return { ran, got: judgedRevision(ran, { git, top, locked, own, one }) };
    } catch (error) {
      return { ran, got: { why: `the answer could not be checked: ${firstLine(error)}` } };
    }
  } finally {
    own.drop();
  }
}

/**
 * §4's way back: the developer's flag journalled and posted, then the author of the revision in force, in a fresh session,
 * revises the test or keeps it, each answer a revision of its own. A third flag is a block, and starts no author.
 * @param {{ car: number, train?: number | null, why: string, finding?: string | null, pr?: number | null, worktree: string, command?: string | null, env?: NodeJS.ProcessEnv }} o @param {Partial<Deps>} [deps]
 * @returns {Promise<{ code: number, result: Record<string, unknown> }>}
 */
export async function flagTest({ car, train = null, why, finding = null, pr = null, worktree, command = null, env = process.env }, deps = {}) {
  const d = { ...DEPS, ...deps };
  const end = (/** @type {keyof typeof EXIT} */ state, /** @type {Record<string, unknown>} */ more) => ({ code: EXIT[state], result: { car, state, ...more } });
  const git = gitIn(worktree);
  const at = await flaggable(d, car, git);
  if ('why' in at) return end('refused', { why: at.why });
  const { lock, base, flag, by } = at;
  const top = git(['rev-parse', '--show-toplevel']).trim();
  const settings = loadSettings({ env, repoRoot: top });
  /** @type {ReturnType<typeof authorOfLock>} */
  let who;
  try {
    who = authorOfLock(by, command, settings);
  } catch (error) {
    return end('refused', { why: firstLine(error) });
  }
  const words = `flag ${flag}${finding ? ` (${finding})` : ''}: ${scrub(why.trim()).slice(0, 1000)}`;
  const head = git(['rev-parse', 'HEAD']).trim();
  const branch = git(['branch', '--show-current']).trim();
  const event = (/** @type {string} */ stage, /** @type {string} */ detail, at = head) => eventRow({ id: `${car}:${stage}:${flag}:${d.now()}`, stage, ts: new Date().toISOString(), pr, car, branch, head: at, detail, source: 'locked-test' });
  const blocked = flag > FLAGS_ANSWERED;
  await d.write({ car_events: [event('test_flagged', blocked ? `${CONTESTED}: ${words}` : words)] });
  const locked = lock.files.map((f) => f.path);
  post(d, pr ?? car, flagComment({ car, flag, finding, said: words, files: locked, blocked }));
  if (blocked) return end('blocked', { flag, block: CONTESTED, why: `#${car}: ${CONTESTED}. Two flags were answered and this third one starts no author: the car stops at its stage, the lane hands it back blocked (car-result.mjs --block "${CONTESTED}"), and the owner reads it with the train's report` });
  const skip = unanswerable(who, armState(settings), command, d);
  if (skip || 'why' in who) return end('unanswered', { flag, why: skip });
  const until = d.now() + BUDGET_MS;
  const one = (/** @type {string} */ f, root = top) => d.one(f, { env: withoutSecrets(env), root, settings, timeoutMs: Math.max(1000, until - d.now()) });
  const asked = await askAuthor({ d, who, git, base, top, locked, one, values: { car: String(car), issue: d.issue(car).text, words, testOne: String(settings.get('testOne')) }, runner: { env, command } });
  if (!('ran' in asked)) return end('unanswered', { flag, why: asked.why });
  const { ran, got } = asked;
  if ('why' in got) {
    reset(git, head);
    await d.write({ locked_tests: [unansweredRow({ car, train, pr, lock, ran, harness: command ? null : who.harness, reason: `${words} · unanswered: ${got.why}` })] });
    return end('unanswered', { flag, why: got.why, author: ran.execution });
  }
  const answered = await recordAnswer({ d, car, train, pr, lock, flag, ran, got, harness: command ? null : who.harness, words, git, branch, event });
  return end(answered.state, answered.more);
}

const RULING_LINK = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:issues|pull)\/([1-9]\d{0,9})(?:#issuecomment-([1-9]\d{0,19}))?$/;

/** @param {string} url @param {typeof ghText} [gh] @returns {Ruling} */
export function githubRuling(url, gh = ghText) {
  const asked = RULING_LINK.exec(url.trim());
  if (!asked) throw new Error('not a link to an issue, a pull request or a comment on one on GitHub');
  const got = JSON.parse(gh(['api', `repos/${asked[1]}/issues/${asked[3] ? `comments/${asked[3]}` : asked[2]}`]));
  const at = RULING_LINK.exec(String(got?.html_url ?? ''));
  if (!at || at[2] !== asked[2] || at[3] !== asked[3]) throw new Error(`GitHub answered with ${String(got?.html_url ?? 'no link').slice(0, 200)}`);
  return { repo: at[1].toLowerCase(), text: String(got.body ?? ''), url: at[0] };
}

/** @param {{ d: Deps, car: number, owner: string, env: NodeJS.ProcessEnv, settings: ReturnType<typeof loadSettings> }} c @returns {{ why: string } | { login: string }} */
function ruler({ d, car, owner, env, settings }) {
  const owners = ownersNow((k) => settings.get(k));
  const login = identity(owner);
  if (!owners) return { why: 'RT_OWNERS is unset, so no login may rule a locked test: name the owners in the product file (#1979)' };
  if (!login || !owners.includes(login)) return { why: `${owner} is not one of RT_OWNERS (${owners.join(', ')})` };
  const me = executionOf({ env });
  if (!me) return { why: `this session gives no identity, so it cannot be told from #${car}'s developer: set RT_EXECUTION=` + '<host>:<session>' };
  const own = d.developers(car).find((a) => a.role === 'developer' && couldBeSame(a, me));
  return own ? { why: `this session ${me.id} could be #${car}'s developer ${own.id}: the conductor records a ruling, never the car's developer` } : { login };
}

/** @param {Deps} d @param {string} ruling @returns {{ why: string } | { ruled: Ruling }} */
function ruledText(d, ruling) {
  try {
    const ruled = d.ruling(ruling);
    if (ruled.repo !== d.repo().toLowerCase()) return { why: `the ruling ${ruled.url} is not on ${d.repo()}` };
    return ruled.text.trim() ? { ruled } : { why: `the ruling ${ruled.url} says nothing` };
  } catch (error) {
    return { why: `the ruling ${ruling} could not be read (${firstLine(error)})` };
  }
}

/** @param {Deps} d @param {number} car @returns {Promise<{ why: string } | { lock: Revision, written: Revision[] }>} */
async function lockInForce(d, car) {
  try {
    const revisions = await d.revisions(car);
    const lock = revisions.at(-1);
    const written = revisions.filter((r) => r.state === 'locked' && r.commit);
    return lock && lock.state !== 'none' && lock.files.length && written.length ? { lock, written } : { why: `#${car} has no locked revision in force to rule on` };
  } catch (error) {
    return { why: `the locked test could not be read (${firstLine(error)})` };
  }
}

/**
 * The ruled commit under the lock's commit rules, its files the lock's and the new test files it adds, each at HEAD as there.
 * @param {{ git: (args: string[]) => string, commit: string, lock: Revision, written: Revision[] }} c
 * @returns {{ why: string } | { base: string, sha: string, files: string[], blobs: Map<string, string> }}
 */
function ruledCommit({ git, commit, lock, written }) {
  try {
    const sha = git(['rev-parse', '--verify', '-q', `${commit}^{commit}`]).trim();
    const head = git(['rev-parse', 'HEAD']).trim();
    if (lock.harness === OWNER && lock.commit === sha) return { why: `revision ${lock.revision} already records the ruling at ${sha.slice(0, 7)}` };
    const problems = commitProblems((_, args) => git(args), [...written, { ...lock, revision: lock.revision + 1, commit: sha, files: [] }], head);
    if (problems.length) return { why: problems.join('; ') };
    const added = git(['-c', 'core.quotePath=false', 'diff-tree', '-r', '--no-renames', '--name-only', '--diff-filter=A', `${sha}^`, sha]).split('\n').filter((f) => f && isTestPath(f));
    const files = [...new Set([...lock.files.map((f) => f.path), ...added])].sort();
    const blobs = blobsAt(git, sha, files);
    const at = blobsAt(git, head, files);
    const gone = files.filter((f) => !blobs.has(f));
    if (gone.length) return { why: `the ruled commit ${sha.slice(0, 7)} deletes or moves ${gone.slice(0, 5).join(', ')}` };
    const moved = files.filter((f) => at.get(f) !== blobs.get(f));
    if (moved.length) return { why: `a locked file at HEAD is not the ruled commit's (${moved.slice(0, 5).join(', ')}): the lock would hold the head` };
    return { base: git(['rev-parse', '--verify', '-q', `${written[0].commit}^`]).trim(), sha, files, blobs };
  } catch (error) {
    return { why: `${commit} or the lock's commits cannot be read in this checkout (${firstLine(error)})` };
  }
}

/**
 * Every refusal in turn, cheapest first; what the ruling records otherwise.
 * @param {{ d: Deps, car: number, commit: string, ruling: string, owner: string, git: (args: string[]) => string, env: NodeJS.ProcessEnv, settings: ReturnType<typeof loadSettings> }} c
 * @returns {Promise<{ why: string } | { lock: Revision, base: string, sha: string, login: string, ruled: Ruling, files: string[], blobs: Map<string, string> }>}
 */
async function rulable({ d, car, commit, ruling, owner, git, env, settings }) {
  const who = ruler({ d, car, owner, env, settings });
  if ('why' in who) return who;
  const said = ruledText(d, ruling);
  if ('why' in said) return said;
  const held = await lockInForce(d, car);
  if ('why' in held) return held;
  if (!isClean(git)) return { why: 'the worktree is not clean: a ruling is checked at the commit the car stands on' };
  const at = ruledCommit({ git, commit, ...held });
  return 'why' in at ? at : { ...at, lock: held.lock, login: who.login, ruled: said.ruled };
}

/**
 * Each ruled test file alone (its fixtures in the tree, never run): it must run at the head, and still fail at the car's base, in a tree as a revise's author has.
 * @param {{ files: string[], git: (args: string[]) => string, base: string, top: string, one: (file: string, root?: string) => ReturnType<typeof testOne> }} c @returns {string | null}
 */
function ruledRuns({ files, git, base, top, one }) {
  const run = files.filter(isRunnableTest);
  if (!run.length) return `the ruled files: ${NO_RUNNABLE}`;
  const broken = run.map((f) => one(f)).find((r) => r.verdict === 'broken');
  if (broken) return `${broken.file} did not run at the car's head: ${broken.why.join('; ')}`;
  /** @type {OwnTree} */
  let own;
  try {
    own = authorTree({ git, base, top, files });
  } catch (error) {
    return `the tree at the car's base could not be made: ${firstLine(error)}`;
  }
  try {
    const at = run.map((f) => one(f, own.dir));
    const passed = at.find((r) => r.verdict === 'passed');
    const unrun = at.find((r) => r.verdict === 'broken');
    if (passed) return `${passed.file} passes on the car's base: the ruled test shows no bug`;
    return unrun ? `${unrun.file} did not run at the car's base: ${unrun.why.join('; ')}` : null;
  } finally {
    own.drop();
  }
}

/**
 * §4's last word (#2090): the owner's ruling recorded by the conductor as the next revision, the ruled commit's files the
 * lock, the owner its author. It counts no flag.
 * @param {{ car: number, train: number, commit: string, ruling: string, owner: string, pr?: number | null, worktree: string, env?: NodeJS.ProcessEnv }} o @param {Partial<Deps>} [deps]
 * @returns {Promise<{ code: number, result: Record<string, unknown> }>}
 */
export async function ruleTest({ car, train, commit, ruling, owner, pr = null, worktree, env = process.env }, deps = {}) {
  const d = { ...DEPS, ...deps };
  const end = (/** @type {keyof typeof EXIT} */ state, /** @type {Record<string, unknown>} */ more) => ({ code: EXIT[state], result: { car, state, ...more } });
  const git = gitIn(worktree);
  const top = git(['rev-parse', '--show-toplevel']).trim();
  const settings = loadSettings({ env, repoRoot: top });
  const ok = await rulable({ d, car, commit, ruling, owner, git, env, settings });
  if ('why' in ok) return end('refused', { why: ok.why });
  const { lock, base, sha, login, ruled, files, blobs } = ok;
  const test = armState(settings);
  if (test.cause) return end('refused', { why: `${test.said}: the ruled test cannot be run` });
  const until = d.now() + BUDGET_MS;
  const one = (/** @type {string} */ f, root = top) => d.one(f, { env: withoutSecrets(env), root, settings, timeoutMs: Math.max(1000, until - d.now()) });
  const unfit = ruledRuns({ files, git, base, top, one });
  if (unfit) return end('refused', { why: unfit });
  const revision = lock.revision + 1;
  const author = `${OWNER}:${login}`;
  const said = scrub(ruled.text.replace(/\s+/g, ' ').trim()).slice(0, 300);
  const row = { car_issue: car, revision, recorded_at: new Date().toISOString(), source: 'locked-test', train_issue: train, pr, state: 'locked', commit: sha, author, author_model: null, harness: OWNER, reason: `ruling ${ruled.url}: ${said}`, billing: 'none' };
  const event = eventRow({ id: `${car}:test_revised:${revision}`, stage: 'test_revised', ts: row.recorded_at, pr, car, branch: git(['branch', '--show-current']).trim(), head: sha, detail: `revision ${revision}: the owner's ruling`, source: 'locked-test' });
  const failed = await unwritten(d, { locked_tests: files.map((p) => ({ ...row, path: p, blob: blobs.get(p) ?? null })), car_events: [event] });
  if (failed) return end('unrecorded', { revision, commit: sha, files, why: `the ruling was not recorded (${failed}): run ruling again` });
  post(d, pr ?? car, `**Locked test ruled (#2090):** revision ${revision} of #${car}'s locked test is the owner's ruling, ${inlineCode(author)}: ${files.map((p) => inlineCode(p)).join(', ')} as \`${sha.slice(0, 7)}\` has it. A ruling counts no flag.\n\n${ruled.url}\n\n${codeBlock(scrubPosted(said), 4000)}\n`);
  return end('ruled', { revision, commit: sha, files, author, ruling: ruled.url });
}

const OPTIONS = /** @type {const} */ ({ car: { type: 'string' }, train: { type: 'string' }, base: { type: 'string' }, model: { type: 'string' }, worktree: { type: 'string' }, out: { type: 'string' }, command: { type: 'string' }, why: { type: 'string' }, finding: { type: 'string' }, pr: { type: 'string' }, commit: { type: 'string' }, ruling: { type: 'string' }, owner: { type: 'string' } });
const WHOLE = /^[1-9]\d{0,9}$/;
const USAGE = 'usage: locked-tests.mjs write --car <n> --train <issue> --base origin/train/<V> [--model <m>] [--worktree <dir>] [--out <file>]\n       locked-tests.mjs check --car <n> --train <issue> [--worktree <dir>]\n       locked-tests.mjs flag --car <n> --why "<what is wrong>" [--train <issue>] [--finding <id>] [--pr <n>] [--worktree <dir>] [--out <file>]\n       locked-tests.mjs ruling --car <n> --train <issue> --commit <sha> --ruling <link> --owner <login> [--pr <n>] [--worktree <dir>] [--out <file>]\n';

/** @param {Record<string, any>} a */
const rulingArgs = (a) => /^[0-9a-f]{7,40}$/i.test(a.commit ?? '') && Boolean(a.ruling?.trim()) && Boolean(a.owner?.trim()) && WHOLE.test(a.pr ?? '1');

/** Throws on wrong arguments. @param {string[]} argv @returns {{ command: string, a: Record<string, any> }} */
function argsOf(argv) {
  const parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
  const command = parsed.positionals.join(' ');
  /** @type {Record<string, any>} */
  const a = parsed.values;
  if (!['write', 'check', 'flag', 'ruling'].includes(command)) throw new Error('the commands are write, check, flag and ruling');
  const flag = command === 'flag';
  if (![a.car, a.train ?? (flag ? '1' : '')].every((n) => WHOLE.test(n ?? ''))) throw new Error('--car and --train are whole numbers');
  if (command === 'write' && !/^origin\/train\/[\w.-]+$/.test(a.base ?? '')) throw new Error('write takes --base origin/train/<V>');
  if (flag && !a.why?.trim()) throw new Error('flag takes --why "<what is wrong with the test>"');
  if (flag && !WHOLE.test(a.pr ?? '1')) throw new Error('--pr is a whole number');
  if (flag && !/^[A-Za-z0-9]{1,16}$/.test(a.finding ?? 'R1S1')) throw new Error('--finding is a finding id (R1S2)');
  if (command === 'ruling' && !rulingArgs(a)) throw new Error('ruling takes --commit <sha>, --ruling <link>, --owner <login>, and --pr a whole number');
  return { command, a };
}

const whole = (/** @type {string | undefined} */ n) => (n ? Number(n) : null);

/** @param {{ car: number, train: number, worktree: string, env: NodeJS.ProcessEnv, out: (s: string) => void, deps: Record<string, unknown> }} o */
async function checkLock({ car, train, worktree, env, out, deps }) {
  const git = gitIn(worktree);
  const why = await lockedTestRefusal({ car, train, head: git(['rev-parse', 'HEAD']).trim(), sh: (_, args) => git(args), env, log: (l) => out(`${l}\n`), ...deps });
  if (why) out(`locked-test: ${why}\n`);
  return why ? 1 : 0;
}

/** @param {string[]} argv @param {{ out?: (s: string) => void } & Partial<Deps> & { env?: NodeJS.ProcessEnv }} [o] */
export async function main(argv, { out = (s) => process.stdout.write(s), env = process.env, ...deps } = {}) {
  /** @type {ReturnType<typeof argsOf>} */
  let args;
  try {
    args = argsOf(argv);
  } catch (error) {
    process.stderr.write(`locked-test: ${firstLine(error)}\n${USAGE}`);
    return EXIT.usage;
  }
  const { command, a } = args;
  const worktree = path.resolve(a.worktree ?? process.cwd());
  const car = Number(a.car);
  if (command === 'check') return checkLock({ car, train: Number(a.train), worktree, env, out, deps });
  const stand = a.command ? path.resolve(a.command) : null;
  const { code, result } = command === 'ruling'
    ? await ruleTest({ car, train: Number(a.train), commit: a.commit, ruling: a.ruling, owner: a.owner, pr: whole(a.pr), worktree, env }, deps)
    : command === 'flag'
    ? await flagTest({ car, train: whole(a.train), why: a.why, finding: a.finding ?? null, pr: whole(a.pr), worktree, command: stand, env }, deps)
    : await writeTest({ car, train: Number(a.train), base: a.base, model: a.model ?? null, worktree, command: stand, env }, deps);
  const text = `${JSON.stringify(result)}\n`;
  if (a.out) fs.writeFileSync(a.out, text);
  out(text);
  return code;
}

if (isMain(import.meta.url)) {
  runMain('locked-test', async () => {
    process.exitCode = await main(process.argv.slice(2));
  }, { what: 'no locked test written' });
}
