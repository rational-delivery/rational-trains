#!/usr/bin/env node
// @ts-check
// node rational-trains/train/lane-exec.mjs --turn --car <n> --worktree <dir> --base origin/train/<V> [--executor codex|command]
//      [--command <script>] [--number <n>] [--execution <host>:<session>] [--model <m>] [--effort <e>] [--train <issue>]
//      [--pr <n>] [--fix <file>] [--failed <file>] [--test-one <command>] [--body <file>] [--scratch <dir>]
// node rational-trains/train/lane-exec.mjs --car <n> --train <issue> --base origin/train/<V> [--executor codex|command]
//      [--command <script>] [--worktree <dir>] [--branch <b>] [--model <m>] [--effort <e>] [--verifier-model <m>] [--turns <n>]
//      [--body <file>] [--scratch <dir>]
// Exit 0 the turn's answer is done or the car is ready, 2 blocked, 64 usage; stdout the result as JSON (executor contract §4, #1735, #1747).
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { isCopy } from '../ci/static/ratchet.mjs';
import { isRunning, reviewFiles } from '../cloud-reviewer/car-report.mjs';
import { CODEX_MODEL, costSaid, limitOf, planLogin, readEvents, readRates, SHELL_POLICY } from '../cloud-reviewer/codex-train.mjs';
import { sandboxVerdict } from '../cloud-reviewer/lib/codex-sandbox.mjs';
import { blockersOf, countsOnLadder, DEFAULT_ROUNDS, earnsNext, fixesToVerify, fixPushes, loopLine, loopPast } from '../cloud-reviewer/lib/ladder.mjs';
import { isMain, runMain } from '../lib/main.mjs';
import { linksOutOfCheckout } from '../cloud-reviewer/lib/pr-checkout.mjs';
import { cachedRounds } from '../cloud-reviewer/lib/round-loader.mjs';
import { scrub } from '../cloud-reviewer/lib/scrub.mjs';
import { textOf } from '../cloud-reviewer/verify-findings.mjs';
import { issueHere, portsAt, valueOf } from '../lib/code-host/hosts.mjs';
import { config } from '../lib/config.mjs';
import { oldSwitchName, switchName, SWITCHES } from '../lib/env-names.mjs';
import { EXPLICIT, executionOf, recordAuthor } from '../lib/execution-identity.mjs';
import { guarded, readIssue } from '../lib/issue-guard.mjs';
import { layWorktree } from '../lib/lay-worktree.mjs';
import { NONE, productFact } from '../lib/product.mjs';
import { prompt } from '../lib/prompts.mjs';
import { reviewsDir } from '../lib/reviewers.mjs';
import { loadSettings, primaryCheckout, REPO_ROOT } from '../lib/settings.mjs';
import { systemPrefix } from '../lib/system-root.mjs';
import { gcloudToken } from '../quality/journal.mjs';
import { record } from '../quality/record.mjs';
import { worktreePrefix } from '../quality/sessions.mjs';
import { findSecrets } from './brief-check.mjs';
import { carGit } from './car-identity.mjs';
import { evidenceLine, evidenceOf } from '../lib/command-result.mjs';
import { carVerdict } from './done-ids.mjs';
import { hostHere, hostRunner } from './gh-bounded.mjs';
import { collaboratorsOf } from './night-hazards.mjs';
import { manualStep } from './manual-step.mjs';
import { noteRefusal, sideOfLabels } from './queue-notes.mjs';
import { checkReviews } from './queue-reviews.mjs';
import { releaseFiles } from './release-files.mjs';
import { readJournal } from './render.mjs';
import { armOf, carLines, DEFAULT_REVIEWERS, inheritedOf, refusalText, resolve } from './settings.mjs';

/** @typedef {import('../lib/code-host/port.mjs').CodeHost} CodeHost */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LANE_RUN = path.join(HERE, 'lane-run.mjs');
const FAILING = '✖ failing tests:';
const GATE_LOGS = new Map([['tests', 'vitest'], ['suite-crash', 'vitest'], ['system-smoke', 'smoke'], ['copy-integrity', 'copy']]);
/** gcloud storage cat, the driver's own read of the report (never the executor's). @param {string} url @returns {string} */
const catReport = (url) => execFileSync('gcloud', ['storage', 'cat', url], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 60_000 });
/** A lane log's own list of its failures, each test with its error, at most `max` characters. @param {string} text @param {number} [max] */
export const failingBlock = (text, max = 3000) => {
  const at = String(text ?? '').lastIndexOf(FAILING);
  return at < 0 ? '' : String(text).slice(at, at + max).trimEnd();
};
/**
 * #1851: the failing tests a failed suite names, read from its report's lane logs, so the next turn sees which test and
 * why (the report is not the executor's to read). '' when the log names no report or no failed lane.
 * @param {string} log @param {{ cat?: (url: string) => string, read?: (file: string) => string }} [io]
 */
export function failingTests(log, { cat = catReport, read = (f) => fs.readFileSync(f, 'utf8') } = {}) {
  const report = [...String(log ?? '').matchAll(/^== report: (\S+)\/report\.html\s*$/gm)].at(-1)?.[1];
  const gates = [...String(log ?? '').matchAll(/^\s*FAILED GATES (.+)$/gm)].at(-1)?.[1]?.trim().split(/[\s,]+/).filter(Boolean) ?? [];
  if (!report || !gates.length) return '';
  const where = report.startsWith('https://storage.cloud.google.com/') ? `gs://${report.slice('https://storage.cloud.google.com/'.length)}` : report.startsWith('file://') ? fileURLToPath(report) : report;
  const parts = gates.filter((g) => /^(?:product:)?[\w-]+$/.test(g)).map((g) => {
    try {
      const file = `${where}/${g.startsWith('product:') ? `lane-${g.slice('product:'.length)}` : GATE_LOGS.get(g) ?? g}.txt`;
      const output = where.startsWith('gs://') ? cat(file) : read(file);
      const block = failingBlock(output) || output.slice(-3000).trimEnd();
      return block ? `== ${g} lane\n${block}` : '';
    } catch {
      return `== ${g} lane: its log could not be read`;
    }
  });
  return parts.filter(Boolean).join('\n\n');
}

/** The driver's own copy of a tool: of the car's tree, which the executor wrote, only its suite runs. @param {string} rel */
const tool = (rel) => path.join(HERE, '..', rel);
// A hook would run the worktree's own push-guard.mjs, the executor's code, under the driver's login (#1747).
const NO_HOOKS = ['-c', 'core.hooksPath=/dev/null'];
const MAX_TURNS = 8;
const EXECUTORS = Object.freeze(['codex', 'command']);
export const RULES = Object.freeze(['instructions/trains.md', 'instructions/reviews.md', 'instructions/cloud-tests.md', 'skills/writing-tests/SKILL.md']);
const EXIT = Object.freeze({ done: 0, ready: 0, blocked: 2, usage: 64 });
const PASSED = ['PATH', 'HOME', 'CODEX_HOME', 'LANG', 'LC_ALL', 'TERM', 'TMPDIR'];
const SECRET_NAME = /KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL/i;
const OLD_SWITCHES = SWITCHES.map(oldSwitchName);
const AGAIN = new Set(['unreadable', 'failed']);
const TIMED_OUT = 124;
/** The gemini-reviewer job's own timeout, car-report.mjs's for a marker that names none. */
const GEMINI_JOB_SECONDS = 1800;

/** @typedef {{ input: number, cached: number, cacheWrite: number, output: number }} Usage */
/** @typedef {{ status: 'done' | 'blocked', commit: string | null, summary: string, fixed: string[], refused: string[], block: string | null }} Answer */

/** @param {string} worktree @param {number} n @param {string} [what] */
export const laneFile = (worktree, n, what = 'json') => path.join(worktree, 'node_modules', '.lane', `turn-${n}.${what}`);

/** §4's turn file; `brief` the conductor's lane brief body (#1736), `locked` a locked car's test files (#1748), `scratch` the lane's own folder (#2340). @param {{ car: number, title: string, issue: string, branch: string | null, base: string, turn: number, rt?: string, testOne?: string | null, testBudget?: Record<string, number>, fix?: object[], failed?: Record<string, string>, brief?: string | null, locked?: string[], scratch: string }} o */
function turnInput({ car, title, issue, branch, base, turn, rt = systemPrefix(), testOne = null, testBudget = {}, fix = [], failed = {}, brief = null, locked = [], scratch }) {
  return { car, title, issue, branch, base, turn, rules: RULES.map((r) => `${rt}${r}`), testOne, testBudget, fix, failed, scratch, ...(brief == null ? {} : { brief }), ...(locked.length ? { locked } : {}) };
}

/** The test-worker switches the driver was given, as numbers. @param {NodeJS.ProcessEnv} env */
const budgetOf = (env) => Object.fromEntries([switchName('TEST_WORKERS'), oldSwitchName('TEST_WORKERS')].filter((k) => /^[1-9]\d*$/.test(env[k] ?? '')).map((k) => [k, Number(env[k])]));

/** §4: workspace-write in the worktree (its turn's temp folder, #1845, and the lane's scratch folder, #2340), its shell given no *KEY* variable, the prompt on stdin. @param {{ worktree: string, answer: string, model: string, effort: string | null, tmp?: string | null, scratch?: string | null }} o */
export function codexArgs({ worktree, answer, model, effort, tmp = null, scratch = null }) {
  return ['exec', '-s', 'workspace-write', '-C', worktree, ...[tmp, scratch].flatMap((dir) => (dir ? ['--add-dir', dir] : [])), '--json', '-o', answer, '-c', `model="${model}"`, ...(effort ? ['-c', `model_reasoning_effort="${effort}"`] : []), '-c', SHELL_POLICY, '-'];
}

/** @param {{ executor: string, worktree: string, turnFile: string, answer: string, model: string | null, effort: string | null, command?: string | null, tmp?: string | null, scratch?: string | null }} o @returns {[string, string[]]} */
export function executorCommand({ executor, worktree, turnFile, answer, model, effort, command, tmp = null, scratch = null }) {
  if (executor === 'codex') return ['codex', codexArgs({ worktree, answer, model: model ?? CODEX_MODEL, effort, tmp, scratch })];
  return [process.execPath, [String(command), turnFile, answer]];
}

/** No credential reaches the executor: a short allowlist, the system's own non-secret names, and the run's identity. @param {NodeJS.ProcessEnv} env @param {{ execution: string, model: string | null, tmp?: string | null }} o */
export function executorEnv(env, { execution, model, tmp = null }) {
  const own = (/** @type {string} */ k) => (k.startsWith('RT_') || OLD_SWITCHES.includes(k)) && !SECRET_NAME.test(k);
  const kept = Object.entries(env).filter(([k, v]) => v != null && (PASSED.includes(k) || own(k)));
  return { ...Object.fromEntries(kept), ...(tmp ? { TMPDIR: tmp } : {}), RT_EXECUTION: execution, ...(model ? { RT_EXECUTION_MODEL: model } : {}) };
}

/** #1845: the turn's temp folder, outside any checkout (a test copies the system, or wants "not a git checkout"), made writable by --add-dir. @param {{ car: number, turn: number, base?: string }} o */
export const executorTmp = ({ car, turn, base = os.tmpdir() }) => path.join(base, `rt-lane-${Number(car)}-turn-${Number(turn)}`);

/** Emptied before its turn, so no earlier turn's files are found. @param {string} dir */
export function freshTmp(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** The last fenced block, else the whole message, as §4's answer. @param {string | null | undefined} text @returns {{ answer: Answer } | { error: string }} */
export function parseAnswer(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return { error: 'no answer: the turn ended without a final message' };
  const block = [...raw.matchAll(/```[a-z]*\n([\s\S]*?)\n```/g)].at(-1)?.[1] ?? raw;
  let a;
  try {
    a = JSON.parse(block);
  } catch (error) {
    return { error: `the answer's JSON block does not parse (${/** @type {Error} */ (error).message})` };
  }
  if (!a || typeof a !== 'object' || Array.isArray(a)) return { error: 'the answer is not one JSON object' };
  if (a.status !== 'done' && a.status !== 'blocked') return { error: `status is ${JSON.stringify(a.status)}, neither done nor blocked` };
  const list = (/** @type {unknown} */ v) => (v == null ? [] : Array.isArray(v) && v.every((s) => typeof s === 'string') ? v : null);
  const [fixed, refused] = [list(a.fixed), list(a.refused)];
  if (!fixed || !refused) return { error: 'fixed and refused are lists of strings' };
  const said = (/** @type {unknown} */ v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  if (a.status === 'done' && !said(a.commit)) return { error: 'a done answer has no commit message' };
  if (a.status === 'blocked' && !said(a.block)) return { error: 'a blocked answer does not say why in block' };
  return { answer: { status: a.status, commit: said(a.commit), summary: said(a.summary) ?? '', fixed, refused, block: a.status === 'blocked' ? said(a.block) : null } };
}

/**
 * How the run ended (turn_usage's outcome) and its reason. A run that exited non-zero counts only its answer file,
 * never the last message of the run.
 * @param {{ code: number | null, stdout: string, file: string, last: string }} run
 */
export function outcomeOf({ code, stdout, file, last }) {
  const limit = limitOf(stdout);
  if (limit) return { outcome: 'limit', detail: `the plan's usage limit${limit.resetsAt ? `, it resets ${limit.resetsAt}` : ''}`, answer: null };
  const filed = parseAnswer(file);
  const read = 'answer' in filed || code !== 0 || file.trim() ? filed : parseAnswer(last);
  if ('answer' in read) return { outcome: read.answer.status, detail: read.answer.block, answer: read.answer };
  if (code !== 0) return { outcome: 'failed', detail: code === TIMED_OUT ? 'stopped at the step ceiling (exit 124)' : `exit ${code}, no answer`, answer: null };
  return { outcome: 'unreadable', detail: read.error, answer: null };
}

/** One turn_usage row (#1752): usage unknown is NULL, never 0. @param {{ car: number, execution: string, turn: number, executor: string, outcome: string, detail: string | null, pr: number | null, train: number | null, model: string | null, effort: string | null, startedAt: string, seconds: number, usage: Usage, billing: string, costUsd: number | null }} o */
function usageRow({ car, execution, turn, executor, outcome, detail, pr, train, model, effort, startedAt, seconds, usage, billing, costUsd }) {
  const known = Boolean(usage.input || usage.output);
  return {
    car_issue: car, execution, turn, recorded_at: new Date().toISOString(), source: 'lane-exec', executor, outcome, pr, train_issue: train, model, effort, started_at: startedAt, seconds,
    tokens_input: known ? usage.input : null, tokens_cached: known ? usage.cached : null, tokens_output: known ? usage.output : null,
    cost_usd: costUsd, billing, detail: detail ? scrub(detail).slice(0, 300) : null,
  };
}

/** The executor under lane-run.mjs in the worktree, the prompt on stdin. @param {string[]} argv @param {{ cwd: string, env: NodeJS.ProcessEnv, input: string }} o @returns {Promise<{ code: number | null, stdout: string }>} */
function underLaneRun(argv, { cwd, env, input }) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [LANE_RUN, ...argv], { cwd, env, stdio: ['pipe', 'pipe', 'inherit'] });
    const chunks = [];
    child.stdout.on('data', (d) => chunks.push(d));
    child.on('error', () => resolve({ code: null, stdout: '' }));
    child.on('close', (code) => resolve({ code, stdout: Buffer.concat(chunks).toString('utf8') }));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

/** @param {string} file */
const readOr = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
};

/** @typedef {{ car: number, title: string, issue: string, labels: string[], branch: string | null, base: string, turn: number, executor: string, command?: string | null, execution: string, model: string | null, effort: string | null, train: number | null, pr: number | null, testOne: string | null, fix: object[], failed: Record<string, string>, worktree: string, billing: string, env: NodeJS.ProcessEnv, scratch: string, brief?: string | null, locked?: string[] }} Turn */

/** Steps 2 to 4 of §4, and the turn's row whatever it ended in. @param {Turn} t @param {{ write?: typeof record, rates?: object | null }} [deps] */
async function oneTurn(t, { write = record, rates = readRates() } = {}) {
  const rt = systemPrefix();
  const turnFile = laneFile(t.worktree, t.turn);
  const answer = laneFile(t.worktree, t.turn, 'answer.md');
  for (const dir of [path.dirname(turnFile), t.scratch]) fs.mkdirSync(dir, { recursive: true });
  fs.rmSync(answer, { force: true });
  fs.writeFileSync(turnFile, `${JSON.stringify(turnInput({ ...t, rt, testBudget: budgetOf(t.env) }), null, 2)}\n`);
  const system = rt === '' || sideOfLabels(t.labels) === 'system';
  const fragment = system ? `${rt}changelog.d/${t.car}.md, its first line **Change:** breaking, feature or fix (a journal schema change, a renamed setting or an instruction change is breaking), then a few flat bullets` : `changelog.d/${t.car}.md, a few flat bullets in CHANGELOG.md's house style`;
  const input = prompt('lane/exec', { car: String(t.car), worktree: t.worktree, turnFile, fragment, scratch: t.scratch });
  const tmp = freshTmp(executorTmp({ car: t.car, turn: t.turn }));
  const [command, args] = executorCommand({ ...t, turnFile, answer, tmp });
  const started = Date.now();
  const run = await underLaneRun(['--car', String(t.car), '--', command, ...args], { cwd: t.worktree, env: executorEnv(t.env, { ...t, tmp }), input });
  fs.writeFileSync(laneFile(t.worktree, t.turn, 'events.jsonl'), scrub(run.stdout));
  const events = readEvents(run.stdout);
  const ended = outcomeOf({ code: run.code, stdout: run.stdout, file: readOr(answer), last: events.last });
  const costUsd = t.model ? costSaid(`turn ${t.turn} of #${t.car}`, run.stdout, { model: t.model, rates, env: t.env }) : null;
  const row = usageRow({ ...t, ...ended, startedAt: new Date(started).toISOString(), seconds: Math.round((Date.now() - started) / 1000), usage: events.usage, costUsd });
  await write({ turn_usage: [row] });
  return { turn: t.turn, ...ended, row };
}

/** A turn, and one more with the parse error when it gave no readable answer; then a block. @param {Turn} t @param {Parameters<typeof oneTurn>[1]} [deps] */
async function takeTurn(t, deps) {
  const first = await oneTurn(t, deps);
  const last = AGAIN.has(first.outcome) ? await oneTurn({ ...t, turn: t.turn + 1, failed: { ...t.failed, answer: String(first.detail) } }, deps) : first;
  const status = last.outcome === 'done' ? 'done' : 'blocked';
  const block = last.outcome === 'blocked' ? last.detail : last.outcome === 'limit' ? `plan limit: ${last.detail}` : status === 'blocked' ? `no readable answer in two turns: ${last.detail}` : null;
  return { status, block, execution: t.execution, turns: AGAIN.has(first.outcome) ? [first.turn, last.turn] : [first.turn], answer: last.answer };
}

const OPTIONS = /** @type {const} */ ({
  turn: { type: 'boolean' }, car: { type: 'string' }, worktree: { type: 'string' }, base: { type: 'string' }, executor: { type: 'string', default: 'codex' }, command: { type: 'string' },
  number: { type: 'string', default: '1' }, execution: { type: 'string' }, model: { type: 'string' }, effort: { type: 'string' }, train: { type: 'string' }, pr: { type: 'string' },
  fix: { type: 'string' }, failed: { type: 'string' }, 'test-one': { type: 'string' }, branch: { type: 'string' }, 'verifier-model': { type: 'string' }, turns: { type: 'string' }, body: { type: 'string' }, scratch: { type: 'string' },
});
const WHOLE = /^[1-9]\d{0,9}$/;

/** @param {Record<string, any>} a @returns {string | null} */
function turnRefusal(a) {
  if (![a.car, a.number].every((n) => WHOLE.test(n ?? '')) || [a.train, a.pr].some((n) => n != null && !WHOLE.test(n))) return '--car, --number, --train and --pr are whole numbers';
  return !a.worktree || !fs.existsSync(a.worktree) || !a.base ? "--worktree is the car's worktree, and --base its train branch" : null;
}

/** @param {Record<string, any>} a @returns {string | null} */
function carRefusal(a) {
  if (![a.car, a.train].every((n) => WHOLE.test(n ?? '')) || [a.pr, a.turns].some((n) => n != null && !WHOLE.test(n))) return '--car, --train, --pr and --turns are whole numbers';
  if (!/^origin\/train\/[\w.-]+$/.test(a.base ?? '')) return "--base is the car's train branch, origin/train/<V>";
  return a.branch != null && !/^(?:feat|fix)\/\d+-[\w.-]+$/.test(a.branch) ? '--branch is feat/<car>-<slug> or fix/<car>-<slug>' : null;
}

/** @param {string[]} argv @returns {Record<string, any> | string} the options, or why they are none */
function parseTurn(argv) {
  /** @type {Record<string, any>} */
  let a;
  try {
    a = parseArgs({ args: argv, options: OPTIONS, strict: true }).values;
  } catch (error) {
    return /** @type {Error} */ (error).message;
  }
  const wrong = a.turn ? turnRefusal(a) : carRefusal(a);
  if (wrong) return wrong;
  if (!EXECUTORS.includes(a.executor)) return `--executor is ${EXECUTORS.join(' or ')}`;
  if (a.executor === 'command' && !a.command) return '--command names the stand-in script';
  return a;
}

/** @param {string} file */
const jsonOf = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

/**
 * The issue and its comments as the model reads them, each part fenced, a stranger's as untrusted (issue-guard.mjs).
 * @param {number} car @param {import('../lib/code-host/hosts.mjs').Runner} [gh] @param {string} [repo]
 * @returns {{ title: string, body: string, text: string, labels: string[] }}
 */
export function issueOf(car, gh = hostRunner, repo = config().repo) {
  const read = readIssue(gh, repo, car);
  const labels = issueHere(portsAt(hostHere(), repo, { gh }).tracker, car, ['labels']).labels;
  const text = guarded({ repo, number: car, ...read, collaborators: collaboratorsOf(gh, repo) });
  return { title: String(read.issue.title), body: read.issue.body, text, labels };
}

/** @param {string} worktree */
const branchOf = (worktree) => spawnSync('git', ['-C', worktree, 'branch', '--show-current'], { encoding: 'utf8' }).stdout?.trim() || null;

/** @param {Record<string, any>} a @param {{ said: ReturnType<typeof issueOf>, execution: string, billing: string, branch: typeof branchOf, env: NodeJS.ProcessEnv }} o @returns {Turn} */
function turnOf(a, { said, execution, billing, branch, env }) {
  const car = Number(a.car);
  const worktree = path.resolve(a.worktree);
  const whole = (/** @type {string | undefined} */ n) => (n ? Number(n) : null);
  return {
    car, title: said.title, issue: said.text, labels: said.labels, branch: branch(worktree), base: a.base, turn: Number(a.number), executor: a.executor, command: a.command ? path.resolve(a.command) : null,
    execution, model: a.model ?? (a.executor === 'codex' ? CODEX_MODEL : null), effort: a.effort ?? carLines(said.body, car).set.developerEffort ?? null,
    train: whole(a.train), pr: whole(a.pr), testOne: a['test-one'] ?? null, fix: a.fix ? jsonOf(a.fix) : [], failed: a.failed ? jsonOf(a.failed) : {}, worktree, billing, env, brief: a.brief ?? null,
    scratch: path.resolve(a.scratch ?? path.join(worktree, 'node_modules', '.lane', 'work')),
  };
}

/** @param {string} dir @param {NodeJS.ProcessEnv} [env] @returns {(args: string[]) => string} */
const gitIn = (dir, env) => (args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20, env });

/** A step of git that reaches the code host, as the car where the factory has an account of its own there (#2964); `own` the driver's words before it where it has none. @param {string} dir @param {string[]} args @param {{ env: NodeJS.ProcessEnv, own?: string[] }} o */
async function gitOut(dir, args, { env, own = [] }) {
  const car = await carGit({ dir, env });
  if (!car) return void gitIn(dir)([...own, ...args]);
  try {
    gitIn(dir, car.env)(args);
  } finally {
    car.done();
  }
}

const firstLine = (/** @type {unknown} */ e) => String(/** @type {Error} */ (e)?.message ?? e).split('\n')[0].slice(0, 300);

/** @param {number} car @param {string} title */
export const branchName = (car, title) => `feat/${car}-${String(title).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).slice(0, 5).join('-') || 'car'}`;

/** Step 1: the worktree from the train branch, with the release it pins; one already on the car's branch is the car's own, kept. @param {{ repo: string, worktree: string, branch: string, base: string, env: NodeJS.ProcessEnv }} o */
async function makeWorktree({ repo, worktree, branch, base, env }) {
  if (fs.existsSync(worktree)) {
    const at = branchOf(worktree);
    if (at !== branch) throw new Error(`${worktree} is there on ${at ?? 'no branch'}, not on ${branch}`);
  } else {
    await gitOut(repo, ['fetch', '-q', 'origin'], { env });
    gitIn(repo)(['worktree', 'add', '-q', '-b', branch, worktree, base]);
  }
  layWorktree(worktree);
}

/** The product's install, as the lane brief words it; null for none. @param {string} worktree @param {string | null} [command] RT_INSTALL_COMMAND @returns {[string, string[]] | null} */
function installOf(worktree, command = productFact('installCommand')) {
  if (command === NONE) return null;
  if (command) return ['sh', ['-c', command]];
  if (fs.existsSync(path.join(worktree, 'package-lock.json'))) return ['npm', ['ci']];
  return fs.existsSync(path.join(worktree, 'pnpm-lock.yaml')) ? ['pnpm', ['install']] : null;
}

/** A file's own bytes: a link's target, a folder (a nested repository) its mode alone, a file gone its absence. @param {string} file */
function bytesOf(file) {
  try {
    const st = fs.lstatSync(file);
    if (st.isSymbolicLink()) return `link ${fs.readlinkSync(file)}`;
    return st.isFile() ? fs.readFileSync(file) : `mode ${st.mode}`;
  } catch {
    return 'gone';
  }
}

/** #1775: the primary checkout's status and the content behind it, staged, unstaged and untracked: a second edit of a file the status lists leaves the status alone. @param {string} repo */
export function primaryPrint(repo) {
  const git = gitIn(repo);
  const hash = createHash('sha256').update(git(['status', '--porcelain', '-z'])).update(git(['diff', '--cached', '--raw', '--no-abbrev', '-z']));
  const files = [...git(['diff', '--name-only', '-z']).split('\0'), ...git(['ls-files', '--others', '--exclude-standard', '-z']).split('\0')].filter(Boolean);
  for (const f of files) hash.update(`\0${f}\0`).update(bytesOf(path.join(repo, f)));
  return hash.digest('hex');
}

/** What a turn leaves as it found it: the branch and its HEAD, which the driver alone moves, and the primary checkout. @param {string} worktree @param {string} repo */
const outsideOf = (worktree, repo) => ({ head: `${branchOf(worktree)} ${gitIn(worktree)(['rev-parse', 'HEAD']).trim()}`, primary: primaryPrint(repo) });

/**
 * Step 5, with every change staged: null where the change may be committed, else why not.
 * @param {{ worktree: string, repo: string, before: ReturnType<typeof outsideOf>, base: string, car: number, labels: string[], release?: ReturnType<typeof releaseFiles>, locked?: string[] }} o
 */
export function diffRefusal({ worktree, repo, before, base, car, labels, release = releaseFiles(), locked = [] }) {
  const now = outsideOf(worktree, repo);
  if (now.head !== before.head) return `the turn moved the branch or its HEAD (now ${now.head.slice(0, 60)}): the driver alone commits`;
  if (now.primary !== before.primary) return `the turn changed the primary checkout ${repo}, outside the worktree`;
  const git = gitIn(worktree);
  git(['add', '-A']);
  git(['rm', '-r', '-q', '--cached', '--ignore-unmatch', '--', 'node_modules/.lane']);
  if (!git(['diff', '--cached', '--name-only']).trim()) return 'the turn changed no file';
  const from = git(['merge-base', 'HEAD', base]).trim();
  const status = git(['-c', 'core.quotePath=false', 'diff', '--cached', '--name-status', '--no-renames', from]).split('\n').filter(Boolean).map((l) => l.split('\t'));
  const files = status.map(([, f]) => f);
  const mine = git(['-c', 'core.quotePath=false', 'diff', '--cached', '--name-only', '--no-renames']).split('\n').filter((f) => locked.includes(f));
  if (mine.length) return `the change touches the car's locked test (${mine.join(', ')}): another session wrote it, and it is never the developer's to edit (#1748)`;
  const versionAt = (/** @type {string} */ spec) => {
    try {
      return JSON.parse(git(['show', spec])).version ?? null;
    } catch {
      return null;
    }
  };
  const carried = files.filter((f) => release.list.includes(f) && f !== release.manifest);
  if (release.manifest && versionAt(`${from}:${release.manifest}`) !== versionAt(`:${release.manifest}`)) carried.push(`${release.manifest} (its version)`);
  if (carried.length) return `the change carries a release file (${carried.join(', ')}): a car carries no version and no notes, only its fragment`;
  const leaving = linksOutOfCheckout(worktree, files);
  if (leaving.length) return `a link in the change leads outside the worktree: ${leaving.join(', ')}`;
  const brought = status.filter(([s]) => s !== 'D').map(([, f]) => f);
  return noteRefusal({ target: base.replace(/^origin\//, ''), issue: car, side: sideOfLabels(labels), brought, textOf: (f) => fs.readFileSync(path.join(worktree, f), 'utf8'), copy: isCopy() });
}

/** The product's code host, over the steps' own runner. @param {Pick<Steps, 'gh' | 'codeHost'>} steps @returns {CodeHost} */
const codeHostOf = ({ codeHost, gh }) => codeHost ?? portsAt(hostHere(), config().repo, { gh }).codeHost;

/** The branch's own newest one, never a fork's of its name. @param {CodeHost} codeHost @param {string} branch @param {'open' | 'all'} state @returns {number | null} */
const prOn = (codeHost, branch, state) => valueOf(codeHost.prs({ state, branch, own: true, limit: 1 }, ['number']))[0]?.number ?? null;

/** Step 6's PR: the branch's open one, else a new one into the train branch. @param {{ codeHost: CodeHost, branch: string, target: string, title: string, car: number, summary: string }} o @returns {number} */
export function prOf({ codeHost, branch, target, title, car, summary }) {
  const open = prOn(codeHost, branch, 'open');
  if (open) return open;
  const body = `${summary}\n\nRefs #${car}. Made by train/lane-exec.mjs: the executor changed the files, the driver committed, pushed and opened this PR.`;
  return valueOf(codeHost.openPr({ title: `${title} (#${car})`, body, branch, base: target })).number;
}

/** The round step 7 reviews at `head`, 0 for none: the first, or the next one a round's new real blocker earns (the ladder). @param {{ rounds: any[] | null, head: string, lastRound: number }} o */
export function reviewDue({ rounds, head, lastRound }) {
  const all = Array.isArray(rounds) ? rounds : [];
  const counted = all.filter(countsOnLadder);
  if (counted.at(-1)?.head === head) return 0;
  if (!counted.length) return 1;
  return earnsNext(all, counted.length, lastRound) ? counted.length + 1 : 0;
}

/**
 * Step 8's fix, in §4's shape: each verified real finding the ladder blocks on that no session but the car's authors
 * has verified fixed at `head`.
 * @param {{ rounds: any[] | null, head: string, lastRound: number, words?: (f: any) => string }} o
 */
export function fixesOf({ rounds, head, lastRound, words = () => '' }) {
  const all = Array.isArray(rounds) ? rounds : [];
  const counted = all.filter(countsOnLadder);
  const own = counted.at(-1)?.head === head ? blockersOf(all, counted.length, lastRound).map((b) => b.id) : [];
  const ids = new Set([...own, ...fixesToVerify({ rounds: all, head, lastRound })]);
  return all
    .flatMap((r, i) => [...(r.findings ?? []), ...(r.lateFindings ?? [])].map((f) => ({ ...f, bare: f.id, id: `R${i + 1}${f.id}`, head: r.head })))
    .filter((f) => ids.has(f.id))
    .map((f) => ({ id: f.id, severity: f.severity, where: f.where, title: f.title, text: words(f), verdict: f.verdict, note: f.note ?? '' }));
}

/** The round-1 reviewers the driver starts and never waits for: Gemini, in Antigravity on this machine (#2096). @param {{ round: number, reviewers: string[] }} o @returns {string[]} */
export const backgroundOf = ({ round, reviewers }) => (round === 1 && reviewers.includes('gemini') ? ['gemini'] : []);

/** Step 7's reviewers by the ladder: Sonnet every round; in round 1 Codex beside it, waited for to its own timeout, and Gemini started detached. @param {{ pr: number, round: number, reviewers: string[], effort: string | null }} o */
export function reviewCommands({ pr, round, reviewers, effort }) {
  const codex = round === 1 && reviewers.includes('codex');
  return [
    ['cloud-reviewer/claude-pr.mjs', '--pr', String(pr), ...(effort ? ['--effort', effort] : [])],
    ...(codex ? [['cloud-reviewer/codex-pr.mjs', '--pr', String(pr)]] : []),
    ...backgroundOf({ round, reviewers }).map(() => ['cloud-reviewer/gemini-agy.mjs', '--pr', String(pr), '--detach']),
  ];
}

/**
 * A background reviewer is out while its start marker has not ended and the job's time and five minutes more have not
 * passed, as the car report counts it (#860; executor contract §2.3).
 * @param {string} dir @param {number} pr @param {string} key @param {number} [now]
 */
export function stillOut(dir, pr, key, now = Date.now()) {
  let marker;
  try {
    marker = JSON.parse(fs.readFileSync(path.join(dir, `${key}-${pr}.start.json`), 'utf8'));
  } catch {
    return false;
  }
  return isRunning({ ...marker, startedAt: marker.startedAt ?? marker.started, timeoutSeconds: marker.timeoutSeconds ?? GEMINI_JOB_SECONDS }, marker.head, null, now);
}

/** car-result.mjs's arguments (#1854). @param {{ car: number, pr: number, status: string, block?: string | null, refused?: string[], running?: string[] }} o */
export const handBackArgs = ({ car, pr, status, block = null, refused = [], running = [] }) => ['--car', String(car), '--pr', String(pr), '--status', status, ...(block ? ['--block', block] : []), ...refused.flatMap((r) => ['--refused', r]), ...running.flatMap((k) => ['--running', k])];

/** car-result.mjs's put, its last line; one that fails is said on stderr with its exit. @param {string[]} args @param {string} worktree @param {{ script?: string, err?: (s: string) => void }} [o] */
export function putHandBack(args, worktree, { script = tool('train/car-result.mjs'), err = (s) => process.stderr.write(s) } = {}) {
  const run = spawnSync(process.execPath, [script, ...args], { cwd: worktree, encoding: 'utf8' });
  const last = (/** @type {string | null} */ s) => String(s ?? '').trim().split('\n').at(-1) ?? '';
  if (run.status !== 0) err(`lane-exec: car-result.mjs exited ${run.status ?? run.signal}: ${last(run.stderr) || last(run.stdout) || 'no output'}\n`);
  return last(run.stdout) || last(run.stderr);
}

/** @typedef {import('../lib/command-result.mjs').Evidence} Evidence */
/** @typedef {{ code: number | null, signal: string | null, error: string | null, seconds: number }} Ended */

/** @param {string} cmd @param {string[]} args @param {{ cwd: string, log: string, env?: NodeJS.ProcessEnv }} o @returns {Promise<Ended>} */
export function runEnded(cmd, args, { cwd, log, env = process.env }) {
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const fd = fs.openSync(log, 'a');
  const started = Date.now();
  const seconds = () => Math.round((Date.now() - started) / 1000);
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env, stdio: ['ignore', fd, fd] });
    fs.closeSync(fd);
    child.on('error', (error) => resolve({ code: null, signal: null, error: error.message, seconds: seconds() }));
    child.on('close', (code, signal) => resolve({ code, signal, error: null, seconds: seconds() }));
  });
}

/** @param {string} cmd @param {string[]} args @param {{ cwd: string, log: string, env?: NodeJS.ProcessEnv }} o @returns {Promise<number | null>} */
const runLogged = async (cmd, args, o) => (await runEnded(cmd, args, o)).code;

/** #1736: each step under a lane-run.mjs of its own keeps the step ceiling, under a lane that has none. @param {number} car @param {string} cmd @param {string[]} args @returns {[string, string[]]} */
export const bounded = (car, cmd, args) => [process.execPath, [LANE_RUN, '--car', String(car), '--', cmd, ...args]];
/** @param {string} rel @param {string[]} args @param {{ car: number, cwd: string, log: string }} o */
const node = (rel, args, o) => runLogged(...bounded(o.car, process.execPath, [tool(rel), ...args]), o);
/** @param {NodeJS.ProcessEnv} env */
export const withoutSecrets = (env) => Object.fromEntries(Object.entries(env).filter(([k]) => !SECRET_NAME.test(k) && !/^GIT_CONFIG_(?:COUNT|VALUE_\d+)$/.test(k)));

/**
 * @typedef {{ worktree: typeof makeWorktree, install: (worktree: string, env: NodeJS.ProcessEnv) => void, author: (car: number, execution: string, model: string | null) => void,
 *   doneIds: (o: { car: number, train: number, worktree: string }) => Promise<string | null>, suite: (o: { car: number, worktree: string, env: NodeJS.ProcessEnv, log: string }) => Promise<{ ok: boolean, tail: string, tests?: string, exit?: number | null, evidence?: Evidence | null }>,
 *   review: (o: { car: number, pr: number, round: number, reviewers: string[], effort: string | null, worktree: string, log: string }) => Promise<unknown>,
 *   report: (o: { car: number, pr: number, worktree: string, log: string }) => Promise<unknown>, verify: (o: { car: number, pr: number, model: string, worktree: string, log: string }) => Promise<unknown>,
 *   rounds: (pr: number) => any[], holds: typeof checkReviews, handBack: (args: string[], worktree: string) => string, stillOut: (pr: number, key: string) => boolean, gh: import('../lib/code-host/hosts.mjs').Runner, codeHost?: CodeHost,
 *   lockedTest: (o: { car: number, train: number, base: string, model: string | null, worktree: string, log: string }) => Promise<{ files: string[], block: string | null }>,
 *   stop: (o: { train: number, car: number, block: string }) => Promise<string> }} Steps
 */

/** The install runs the tree's own scripts: on a kept worktree the executor's, so given no credential. @param {string} worktree @param {NodeJS.ProcessEnv} env @param {string | null} [command] */
export function installIn(worktree, env, command = productFact('installCommand')) {
  const how = installOf(worktree, command);
  if (how) execFileSync(how[0], how[1], { cwd: worktree, env: withoutSecrets(env), stdio: ['ignore', 'ignore', 'inherit'] });
}

/** locked-tests.mjs's exit as the car's lock: 2 a block; 0 its files; any other, a tool's hiccup too, no lock (#1748). @param {number | null} code @param {string} text its --out */
export function lockOf(code, text) {
  let said = null;
  try {
    said = JSON.parse(text);
  } catch {}
  if (code === 2) return { files: [], block: `the locked test did not start: ${said?.why ?? 'refused'}` };
  return { files: code === 0 && Array.isArray(said?.files) ? said.files : [], block: null };
}

/** The suite's run, and on a failure its evidence (#2115): lane-run.mjs's 124 is its step ceiling. @param {Parameters<Steps['suite']>[0]} o @param {{ run?: typeof runEnded }} [io] */
export async function runSuite({ car, worktree, env, log }, { run = runEnded } = {}) {
  fs.rmSync(log, { force: true });
  const end = await run(...bounded(car, 'bash', [path.join(worktree, systemPrefix(), 'ci/cloud-test.sh')]), { cwd: worktree, env: withoutSecrets(env), log });
  const text = readOr(log);
  const ok = end.code === 0;
  const report = [...text.matchAll(/^== report: (\S+)\s*$/gm)].at(-1)?.[1] ?? null;
  const evidence = ok ? null : evidenceOf({ exit: end.code, signal: end.signal, seconds: end.seconds, log, report, output: text, timedOut: end.code === TIMED_OUT, error: end.error });
  return { ok, exit: end.code, tail: text.split('\n').slice(-40).join('\n'), tests: ok ? '' : failingTests(text), evidence };
}

/** A branch's newest PR in any state, so a closed PR's rounds still count its pushes (#2157); null when there is none or the forge cannot say. @param {CodeHost} codeHost @param {string} branch */
function latestPr(codeHost, branch) {
  try {
    return prOn(codeHost, branch, 'all');
  } catch {
    return null;
  }
}

/** @param {number} car */
const loopTitle = (car) => `Loop stop: car #${car},`;

/**
 * #2157: a loop stop with no PR to hand back is one open manual step of the train, which the station pushes once; a
 * resume or a repeated check finds it open and adds none.
 * @param {{ train: number, car: number, block: string, read?: () => Promise<{ stepId: string, status: string, title: string | null }[]>, add?: typeof manualStep }} o
 */
export async function loopStep({ train, car, block, read = async () => (await readJournal([train], { token: gcloudToken(), from: 'write' })).steps.get(Number(train)) ?? [], add = manualStep }) {
  try {
    const open = (await read()).find((s) => s.status === 'open' && String(s.title ?? '').startsWith(loopTitle(car)));
    if (open) return `== ${open.stepId} open already: ${open.title}`;
    const r = await add({ train, action: 'add', title: `${loopTitle(car)} ${block}; the car is stopped and the owner decides its next step` });
    return r.lines[0] ?? `== car #${car}'s loop stop was not recorded`;
  } catch (error) {
    return `== car #${car}'s loop stop was not recorded (${firstLine(error)})`;
  }
}

/** @type {Steps} */
const STEPS = {
  worktree: makeWorktree,
  install: (worktree, env) => installIn(worktree, env),
  author: (car, execution, model) => void recordAuthor(car, /** @type {NonNullable<ReturnType<typeof executionOf>>} */ (executionOf({ env: { [EXPLICIT]: execution, ...(model ? { RT_EXECUTION_MODEL: model } : {}) } }))),
  doneIds: async ({ car, train, worktree }) => {
    /** @type {string[]} */
    const said = [];
    const sh = (/** @type {string} */ cmd, /** @type {string[]} */ args) => execFileSync(cmd, args, { cwd: worktree, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 });
    return (await carVerdict({ car, train, sh, out: (l) => said.push(l) })) ? (said.at(-1) ?? 'done-ids holds the car') : null;
  },
  suite: runSuite,
  review: ({ car, pr, round, reviewers, effort, worktree, log }) => Promise.all(reviewCommands({ pr, round, reviewers, effort }).map(([rel, ...args]) => node(rel, args, { car, cwd: worktree, log: `${log}-${path.basename(rel, '.mjs')}.log` }))),
  report: ({ car, pr, worktree, log }) => node('cloud-reviewer/car-report.mjs', ['--pr', String(pr), '--post'], { car, cwd: worktree, log }),
  verify: ({ car, pr, model, worktree, log }) => node('cloud-reviewer/verify-findings.mjs', ['--pr', String(pr), '--model', model, '--post'], { car, cwd: worktree, log }),
  rounds: (pr) => cachedRounds(pr),
  holds: checkReviews,
  handBack: (args, worktree) => putHandBack(args, worktree),
  stillOut: (pr, key) => stillOut(reviewsDir(), pr, key),
  gh: hostRunner,
  lockedTest: async ({ car, train, base, model, worktree, log }) => {
    const out = `${log}.json`;
    fs.rmSync(out, { force: true });
    const code = await node('train/locked-tests.mjs', ['write', '--car', String(car), '--train', String(train), '--base', base, ...(model ? ['--model', model] : []), '--out', out], { car, cwd: worktree, log });
    return lockOf(code, readOr(out));
  },
  stop: (o) => loopStep(o),
};

/** @typedef {{ turn: number, fix: object[], failed: Record<string, string>, retried: boolean, refused: string[], turns: number[], started: string[], pr: number | null, head: string, outside: ReturnType<typeof outsideOf>, closed?: number | null }} Ride */
/** @typedef {{ t: Turn, repo: string, target: string, train: number, review: { reviewers: string[], effort: string | null, lastRound: number, model: string }, steps: Steps, env: NodeJS.ProcessEnv, loopMax: number }} Car */
/** @typedef {{ status: 'ready' | 'blocked', block: string | null, loop?: string }} End */

/** A refused check is one more turn with its reason, then a block. @param {Ride} ride @param {string} why @returns {End | null} */
function again(ride, why) {
  if (ride.retried) return { status: 'blocked', block: `a check refused the change twice: ${why}` };
  Object.assign(ride, { retried: true, failed: { ...ride.failed, check: why } });
  return null;
}

/** Step 6's commit with the answer's words, pushed before the Done-when IDs on it: a hold hands back a pushed head (#1775). @param {Car} c @param {Ride} ride @param {Answer} answer */
async function committed(c, ride, answer) {
  const git = gitIn(c.t.worktree);
  git([...NO_HOOKS, 'commit', '-q', '-m', String(answer.commit), ...(answer.summary ? ['-m', answer.summary] : [])]);
  ride.head = git(['rev-parse', 'HEAD']).trim();
  delete ride.failed.suite;
  delete ride.failed.tests;
  ride.outside.head = `${c.t.branch} ${ride.head}`;
  await gitOut(c.t.worktree, ['push', '-q', '-u', 'origin', String(c.t.branch)], { env: c.env, own: NO_HOOKS });
  return c.steps.doneIds({ car: c.t.car, train: c.train, worktree: c.t.worktree });
}

/** After the report, the queue's own review and evidence holds on this head (#1732, #1508): null when the car is Ready. @param {Car} c @param {number} pr @param {string} head */
async function holdOf(c, pr, head) {
  const git = gitIn(c.t.worktree);
  const base = git(['merge-base', head, `origin/${c.target}`]).trim();
  const changed = git(['diff', '--name-only', '--no-renames', `${base}..${head}`]).split('\n').filter(Boolean);
  try {
    await c.steps.holds({ pr, head, base, changed, git, env: c.env, log: (l) => process.stderr.write(`${l}\n`), lastRound: () => c.review.lastRound });
    return null;
  } catch (error) {
    return firstLine(error);
  }
}

/** Steps 7 and 8 after the suite: the round's reviews, the report, the verdicts, then the next fix or the car's end. @param {Car} c @param {Ride} ride @returns {Promise<End | null>} */
async function reviewed(c, ride) {
  const { worktree } = c.t;
  const [pr, head, { lastRound }, car] = [Number(ride.pr), ride.head, c.review, c.t.car];
  const log = (/** @type {string} */ what) => laneFile(worktree, ride.turn - 1, what);
  const round = reviewDue({ rounds: c.steps.rounds(pr), head, lastRound });
  if (round) await c.steps.review({ car, pr, round, ...c.review, worktree, log: log('review') });
  ride.started.push(...backgroundOf({ round, reviewers: c.review.reviewers }));
  await c.steps.report({ car, pr, worktree, log: log('report.log') });
  await c.steps.verify({ car, pr, model: c.review.model, worktree, log: log('verify.log') });
  const files = reviewFiles(pr);
  const fix = fixesOf({ rounds: c.steps.rounds(pr), head, lastRound, words: (f) => textOf(f, files) });
  if (fix.length) {
    Object.assign(ride, { fix, failed: {} });
    return null;
  }
  const hold = await holdOf(c, pr, head);
  return hold ? { status: 'blocked', block: hold } : { status: 'ready', block: null };
}

/** One turn and what follows it: the car's end, or null for the next turn. @param {Car} c @param {Ride} ride @param {Parameters<typeof oneTurn>[1]} [deps] @returns {Promise<End | null>} */
async function cycle(c, ride, deps) {
  const { worktree, branch } = c.t;
  const r = await takeTurn({ ...c.t, turn: ride.turn, fix: ride.fix, failed: ride.failed, pr: ride.pr }, deps);
  ride.turns.push(...r.turns);
  ride.turn = Math.max(...r.turns) + 1;
  ride.refused.push(...(r.answer?.refused ?? []));
  if (r.status === 'blocked' || !r.answer) return { status: 'blocked', block: r.block };
  const refusal = diffRefusal({ worktree, repo: c.repo, before: ride.outside, base: c.t.base, car: c.t.car, labels: c.t.labels, locked: c.t.locked });
  if (refusal === 'the turn changed no file' && ride.failed.suite) {
    const [line, ...tail] = ride.failed.suite.split('\n');
    return { status: 'blocked', block: `the suite failed (${line}):\n${ride.failed.tests || tail.join('\n')}${r.answer.summary ? `\n\n${r.answer.summary}` : ''}` };
  }
  const check = refusal ?? (await committed(c, ride, r.answer));
  if (check) return again(ride, check);
  ride.retried = false;
  ride.pr ??= prOf({ codeHost: codeHostOf(c.steps), branch: String(branch), target: c.target, title: c.t.title, car: c.t.car, summary: r.answer.summary });
  const suite = await c.steps.suite({ car: c.t.car, worktree, env: c.env, log: laneFile(worktree, ride.turn - 1, 'suite.log') });
  if (suite.ok) return reviewed(c, ride);
  const { evidence } = /** @type {{ evidence: Evidence }} */ (suite);
  Object.assign(ride, { fix: [], failed: { suite: scrub(`${evidenceLine(evidence)}\n${evidence.tail}`), ...(suite.tests ? { tests: scrub(suite.tests) } : {}) } });
  return null;
}

/** The car's review settings, its verifier's model beside them. @param {Record<string, { value: any }>} settings @param {string} model @returns {Car['review']} */
const reviewOf = (settings, model) => ({ reviewers: settings.reviewers.value ?? [...DEFAULT_REVIEWERS], effort: settings.reviewEffort.value ?? null, lastRound: settings.reviewRounds.value ?? DEFAULT_ROUNDS, model });

/**
 * Step 1 and the lock (#1747, #1748): the car's settings, its worktree and install, its developer and its locked test;
 * the car to ride, or why it cannot start.
 * @param {Record<string, any>} a
 * @param {{ said: ReturnType<typeof issueOf>, execution: string, billing: string, env: NodeJS.ProcessEnv, repo: string, steps: Steps, inherited?: ReturnType<typeof inheritedOf> }} o
 * @returns {Promise<Car | string>}
 */
export async function boarded(a, { said, execution, billing, env, repo, steps, inherited = inheritedOf({ env }) }) {
  const car = Number(a.car);
  const { settings, refused, marks } = resolve({ car, carBody: said.body, defaults: inherited ?? {} });
  const line = refused.find((r) => r.key !== 'developerEffort');
  if (line) return refusalText(line);
  const model = a['verifier-model'] ?? inherited?.developerModel;
  if (!model) return "no verifier's model: give --verifier-model, the model of a session that did not write the car";
  const worktree = path.resolve(a.worktree ?? path.join(path.dirname(repo), `${worktreePrefix()}${car}`));
  try {
    await steps.worktree({ repo, worktree, branch: a.branch ?? branchName(car, said.title), base: a.base, env });
    steps.install(worktree, env);
  } catch (error) {
    return `the worktree was not made: ${firstLine(error)}`;
  }
  const t = turnOf({ ...a, worktree, number: '1' }, { said, execution, billing, branch: branchOf, env });
  steps.author(car, execution, t.model);
  const lock = armOf(car, marks) === 'locked' ? await steps.lockedTest({ car, train: Number(a.train), base: a.base, model: t.model, worktree, log: laneFile(worktree, 0, 'locked-test.log') }) : { files: [], block: null };
  if (lock.block) return lock.block;
  t.locked = lock.files;
  return { t, repo, target: a.base.replace(/^origin\//, ''), train: Number(a.train), steps, env, review: reviewOf(/** @type {Record<string, { value: any }>} */ (settings), model), loopMax: Number(loadSettings({ env }).get('carFixPushesMax')) };
}

/** A resumed car's PR that no --pr named, so a first turn that blocks still hands it back (#1775); null when the forge cannot say. @param {Car} c */
function resumedPr(c) {
  try {
    return c.t.branch ? prOn(codeHostOf(c.steps), c.t.branch, 'open') : null;
  } catch {
    return null;
  }
}

/** The ride before its first commit: its head the branch's own commit, never the outside's "branch sha" pair. @param {Car} c @returns {Ride} */
function rideOf(c) {
  const outside = outsideOf(c.t.worktree, c.repo);
  return { turn: 1, fix: [], failed: {}, retried: false, refused: [], turns: [], started: [], pr: c.t.pr ?? resumedPr(c), head: gitIn(c.t.worktree)(['rev-parse', 'HEAD']).trim(), outside };
}

/** car-result.mjs with the car's head and branch, and each reviewer started in the background still out (#1854). @param {Car} c @param {Ride} ride @param {End} end */
function handedBack(c, ride, end) {
  const pr = Number(ride.pr);
  const running = [...new Set(ride.started)].filter((key) => c.steps.stillOut(pr, key));
  return c.steps.handBack([...handBackArgs({ car: c.t.car, pr, ...end, refused: ride.refused, running }), '--head', ride.head, '--branch', String(c.t.branch)], c.t.worktree);
}

/**
 * #2157: before every developer turn, a resume's first included, the car's known pushes after its last counted round
 * past RT_CAR_FIX_PUSHES_MAX end it blocked, with no turn and no push; an unknown count goes on.
 * @param {Car} c @param {Ride} ride @returns {End | null}
 */
function loopEnd(c, ride) {
  const codeHost = codeHostOf(c.steps);
  const branch = c.t.branch;
  if (!ride.pr && ride.closed === undefined) ride.closed = branch ? latestPr(codeHost, branch) : null;
  const pr = ride.pr ?? ride.closed;
  const rounds = pr ? c.steps.rounds(pr) : [];
  if (!rounds.some(countsOnLadder)) return null;
  const pushed = branch ? codeHost.pushes(branch) : null;
  const count = fixPushes({ rounds, pushes: pushed?.ok ? pushed.value : null });
  if (!loopPast(count, c.loopMax)) return null;
  const line = loopLine(Number(count.count));
  return { status: 'blocked', block: `${line} (RT_CAR_FIX_PUSHES_MAX ${c.loopMax}): its fixes stop, never a round of the lane's own (#2157)`, loop: line };
}

/** Steps 5 to 8 around each turn, at most `most` turns, then the hand-back once the car has a PR. @param {Car} c @param {number} most @param {Parameters<typeof oneTurn>[1]} [deps] */
async function ridden(c, most, deps) {
  const ride = rideOf(c);
  /** @type {End | null} */
  let end = null;
  while (!end && ride.turn <= most) {
    try {
      end = loopEnd(c, ride) ?? (await cycle(c, ride, deps));
    } catch (error) {
      end = { status: 'blocked', block: `the driver's step failed: ${firstLine(error)}` };
    }
  }
  end ??= { status: 'blocked', block: `not Ready in ${most} turns` };
  const handBack = ride.pr ? handedBack(c, ride, end) : end.loop ? await c.steps.stop({ train: c.train, car: c.t.car, block: end.loop }) : null;
  return { ...end, execution: c.t.execution, pr: ride.pr, head: ride.head, turns: ride.turns, handBack };
}

/** The car to Ready or blocked (#1747), and its hand-back once it has a PR. @param {Record<string, any>} a @param {Parameters<typeof boarded>[1]} o @param {Parameters<typeof oneTurn>[1]} [deps] */
async function runCar(a, o, deps) {
  const c = await boarded(a, o);
  if (typeof c === 'string') return { status: 'blocked', block: c, execution: o.execution, pr: null, head: null, turns: [], handBack: null };
  return ridden(c, Number(a.turns ?? MAX_TURNS), deps);
}

/** #1736: the conductor's lane brief body, read whole; one holding a secret by brief-check's shapes reaches no executor. @param {string | undefined} file @returns {{ text: string | null, block?: string }} */
function briefOf(file) {
  if (file == null) return { text: null };
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    return { text: null, block: `the brief's body ${file} cannot be read (${/** @type {NodeJS.ErrnoException} */ (error).code ?? error})` };
  }
  const hits = findSecrets(text);
  if (hits.length) return { text: null, block: `the brief's body holds a secret (${hits.map((h) => `line ${h.line}: ${h.shape}`).join(', ')}): write it again with the credential's name, never its value` };
  return text.trim() ? { text } : { text: null, block: `the brief's body ${file} is empty` };
}

/**
 * A Codex developer starts on the plan's login and a sandbox not refused (#2100); any other executor bills nothing.
 * @param {string} executor @param {typeof planLogin} login @param {() => import('../cloud-reviewer/lib/codex-sandbox.mjs').Verdict} sandbox
 * @returns {{ billing: string | null, stop: string | null }}
 */
function startOf(executor, login, sandbox) {
  if (executor !== 'codex') return { billing: 'none', stop: null };
  const plan = login();
  if (!plan.login) return { billing: null, stop: plan.skip ?? 'no ChatGPT login' };
  const box = sandbox();
  return { billing: plan.login.billing, stop: box.state === 'refused' ? box.line : null };
}

/**
 * @param {string[]} argv
 * @param {{ env?: NodeJS.ProcessEnv, issue?: typeof issueOf, branch?: typeof branchOf, login?: typeof planLogin, sandbox?: () => import('../cloud-reviewer/lib/codex-sandbox.mjs').Verdict, out?: (s: string) => void, repo?: string, steps?: Partial<Steps> } & Parameters<typeof oneTurn>[1]} [o]
 */
export async function main(argv, { env = process.env, issue = issueOf, branch = branchOf, login = planLogin, sandbox = sandboxVerdict, out = (s) => process.stdout.write(s), repo = primaryCheckout(REPO_ROOT) ?? REPO_ROOT, steps = {}, ...deps } = {}) {
  const a = parseTurn(argv);
  if (typeof a === 'string') {
    process.stderr.write(`lane-exec: ${a}\n`);
    return EXIT.usage;
  }
  const car = Number(a.car);
  const execution = a.execution ?? env.RT_EXECUTION ?? `${a.executor}:${randomUUID()}`;
  const brief = briefOf(a.body);
  if (brief.block) {
    out(`${JSON.stringify({ status: 'blocked', block: brief.block, execution, turns: [], answer: null })}\n`);
    return EXIT.blocked;
  }
  a.brief = brief.text;
  const start = startOf(a.executor, login, sandbox);
  if (start.stop) {
    out(`${JSON.stringify({ status: 'blocked', block: start.stop, execution, turns: [], answer: null })}\n`);
    return EXIT.blocked;
  }
  const said = issue(car);
  const refused = a.effort ? null : carLines(said.body, car).refused.find((r) => r.key === 'developerEffort');
  if (refused) {
    out(`${JSON.stringify({ status: 'blocked', block: refusalText(refused), execution, turns: [], answer: null })}\n`);
    return EXIT.blocked;
  }
  const billing = start.billing;
  const result = a.turn ? await takeTurn(turnOf(a, { said, execution, billing, branch, env }), deps) : await runCar(a, { said, execution, billing, env, repo, steps: { ...STEPS, ...steps } }, deps);
  out(`${JSON.stringify(result)}\n`);
  return EXIT[result.status];
}

if (isMain(import.meta.url)) {
  runMain('lane-exec', async () => {
    process.exitCode = await main(process.argv.slice(2));
  }, { what: 'no turn ran' });
}
