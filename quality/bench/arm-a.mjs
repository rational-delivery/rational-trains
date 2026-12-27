#!/usr/bin/env node
// @ts-check
//   node quality/bench/arm-a.mjs --set rtb-1|<manifest.json> --model <m> --effort <e> --runs <k> --out <dir> [--tasks <id,id>] [--timeout 3600]
// Arm A, the bare agent: one headless Claude Code session per task, in its own config, against the task's container.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { isMain, runMain } from '../../lib/main.mjs';
import { methodologyVersion } from '../../lib/methodology.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { EFFORTS, isEffort, isModelName } from '../../train/settings.mjs';
import { removeTask, run, startTask, TOOL_NAME, WORKDIR } from './container.mjs';
import { fetchJson, readSource, taskEntry } from './rtb-set.mjs';

const ARM = 'A';
const RUN_SCHEMA = 'rtb-run/1';
const FILE_TOOLS = Object.freeze(['Read', 'Edit', 'Write', 'Glob', 'Grep']);
export const CONTAINER_TOOL = `mcp__container__${TOOL_NAME}`;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const CONTAINER_CLI = path.join(HERE, 'container.mjs');
// The agent's whole environment: a login of its own is the operator's choice of these two, never ~/.claude.
const PASSED = ['PATH', 'LANG', 'LC_ALL', 'TERM', 'TMPDIR', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'];
// The image's own git config never shapes the patch the harness applies.
const PLAIN_DIFF = ['--no-color', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/'];

/** @typedef {{ instance_id: string, image: string, digest: string, base_commit: string, fail_to_pass_sha256: string, pass_to_pass_sha256: string, abstain?: string }} Task */
/** @typedef {{ step: string, seconds: number, cost_usd: number | null, tokens: number }} Step */

/** The issue text alone: never hints_text, the test patch, FAIL_TO_PASS or PASS_TO_PASS. @param {string} issue */
export function promptOf(issue) {
  return [
    'Resolve the GitHub issue below in the repository in the current directory.',
    `The \`${TOOL_NAME}\` tool runs a bash command inside the task's container, where this repository is mounted at ${WORKDIR} with its environment installed and no network: run code and the repository's tests there.`,
    'Edit files with your file tools. Do not commit. When you stop, the working tree is your answer.',
    '',
    '<issue>',
    String(issue).trim(),
    '</issue>',
    '',
  ].join('\n');
}

/** @param {{ model: string, effort: string, mcpConfig: string }} o */
const claudeArgs = ({ model, effort, mcpConfig }) => [
  '-p', '--model', model, '--effort', effort, '--restricted', '--tools', FILE_TOOLS.join(','),
  '--strict-mcp-config', '--mcp-config', mcpConfig, '--allowedTools', CONTAINER_TOOL, '--permission-mode', 'acceptEdits',
  '--no-session-persistence', '--output-format', 'stream-json', '--verbose',
];

/** @param {string} home @param {NodeJS.ProcessEnv} parent */
export const agentEnv = (home, parent = process.env) => ({
  ...Object.fromEntries(PASSED.filter((k) => parent[k]).map((k) => [k, parent[k]])),
  HOME: home,
  CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
});

// The server's docker keeps the operator's daemon and context; the agent's HOME is a scratch one.
const dockerEnv = (parent = process.env) => ({ DOCKER_CONFIG: parent.DOCKER_CONFIG ?? path.join(os.homedir(), '.docker'), ...(parent.DOCKER_HOST ? { DOCKER_HOST: parent.DOCKER_HOST } : {}) });

/** @param {string} stream @returns {{ cost_usd: number | null, tokens: number, error: string | null }} */
function resultOf(stream) {
  const events = stream.split('\n').filter((l) => l.startsWith('{')).map((l) => { try { return JSON.parse(l); } catch { return null; } });
  const r = events.findLast((e) => e?.type === 'result');
  if (!r) return { cost_usd: null, tokens: 0, error: 'the session ended with no result event' };
  const u = r.usage ?? {};
  const tokens = ['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'].reduce((n, k) => n + (Number(u[k]) || 0), 0);
  // A session without its container tool is no arm A run, whatever patch it leaves.
  const init = events.find((e) => e?.type === 'system' && e.subtype === 'init');
  const tool = init?.mcp_servers?.find((/** @type {any} */ m) => m?.name === 'container');
  const error = tool?.status !== 'connected' ? `the container tool did not connect (${tool?.status ?? 'not listed'})` : r.is_error ? `the session ended in ${r.subtype ?? 'an error'}` : null;
  return { cost_usd: typeof r.total_cost_usd === 'number' ? r.total_cost_usd : null, tokens, error };
}

/** Git on a private index outside the worktree (null: the repository's own), so the agent's index stays as the image left it. */
export const gitIn = (/** @type {string} */ work, /** @type {string | null} */ index, /** @type {string[]} */ args, input = '') =>
  execFileSync('git', ['-c', 'safe.directory=*', '-C', work, ...args], { env: index ? { ...process.env, GIT_INDEX_FILE: index } : process.env, encoding: 'utf8', input, maxBuffer: 1 << 28, stdio: ['pipe', 'pipe', 'pipe'] });

/** The fix and its tests live in commits after the base: every ref, reflog and object the base cannot reach goes. @param {string} work @param {string} base */
function pruneFuture(work, base) {
  const refs = gitIn(work, null, ['for-each-ref', '--no-merged', base, '--format=%(refname)']).split('\n').filter(Boolean);
  if (refs.length) gitIn(work, null, ['update-ref', '--stdin'], refs.map((r) => `delete ${r}\n`).join(''));
  for (const f of ['ORIG_HEAD', 'FETCH_HEAD']) fs.rmSync(path.join(work, '.git', f), { force: true });
  gitIn(work, null, ['reflog', 'expire', '--expire=now', '--all']);
  gitIn(work, null, ['gc', '--prune=now', '--quiet']);
  return refs.length;
}

/**
 * @typedef {{ task: Task, issue: string, name: string, work: string, index: string, before: string, trajectory: string,
 *   timed: (step: string, fn: (s: Step) => Promise<any>) => Promise<any>, session: (step: string, prompt: string, file: string) => Promise<void>, take: () => string }} Ctx
 * @typedef {{ status: string, reason: string | null, patch: string, extra?: object }} Outcome
 * @typedef {{ id: string, config?: object, skip?: (task: Task) => string | null, ready?: (ctx: Ctx) => Promise<Outcome | null>, after?: (ctx: Ctx, patch: string) => Promise<Outcome> }} Arm
 */

/**
 * One task: its container, one session, the patch, the container removed. Never throws: a failure is the task's status.
 * An arm's `ready` may abstain before the session and its `after` decides on the patch, both with the container up.
 * @param {Task} task @param {string} issue
 * @param {{ docker: string, claude: string, model: string, effort: string, timeoutSec: number, scratch: string, trajectory: string, name: string, arm?: Arm }} o
 */
async function runTask(task, issue, o) {
  /** @type {Step[]} */
  const steps = [];
  const timed = async (/** @type {string} */ step, /** @type {(s: Step) => Promise<any>} */ fn) => {
    const t0 = Date.now();
    /** @type {Step} */
    const s = { step, seconds: 0, cost_usd: 0, tokens: 0 };
    steps.push(s);
    try {
      return await fn(s);
    } finally {
      s.seconds = (Date.now() - t0) / 1000;
    }
  };
  const work = path.join(o.scratch, 'repo');
  const home = path.join(o.scratch, 'home');
  const index = path.join(o.scratch, 'index');
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  let patch = '';
  let status = 'failed';
  let reason = null;
  let trajectory = null;
  let extra = {};
  try {
    await timed('container', () => startTask(o.docker, task, { name: o.name, worktree: work }));
    const head = gitIn(work, index, ['rev-parse', 'HEAD']).trim();
    if (head !== task.base_commit) throw new Error(`the image's ${WORKDIR} is at ${head}, not the base commit ${task.base_commit}`);
    await timed('history', async () => pruneFuture(work, task.base_commit));
    // An empty index never takes a tracked file that .gitignore matches: HEAD's tree first (#865).
    gitIn(work, index, ['read-tree', 'HEAD']);
    gitIn(work, index, ['add', '-A']);
    const before = gitIn(work, index, ['write-tree']).trim();
    const mcpConfig = path.join(o.scratch, 'mcp.json');
    const server = { command: process.execPath, args: [CONTAINER_CLI, '--serve', o.name, '--docker', o.docker], env: dockerEnv() };
    fs.writeFileSync(mcpConfig, JSON.stringify({ mcpServers: { container: server } }));
    /** @type {Ctx['session']} */
    const session = (step, prompt, file) => timed(step, async (s) => {
      const agent = await run(o.claude, claudeArgs({ model: o.model, effort: o.effort, mcpConfig }), { cwd: work, env: agentEnv(home), input: prompt, timeoutSec: o.timeoutSec });
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, agent.stdout);
      const result = resultOf(agent.stdout);
      Object.assign(s, { cost_usd: result.cost_usd, tokens: result.tokens });
      if (agent.timedOut) throw new Error(`the session ran past ${o.timeoutSec}s and was stopped`);
      if (agent.code !== 0) throw new Error(`claude exited ${agent.code}: ${agent.all.trim().slice(-300)}`);
      if (result.error) throw new Error(result.error);
    });
    const take = () => (gitIn(work, index, ['add', '-A']), gitIn(work, index, ['diff', '--cached', '--binary', ...PLAIN_DIFF, before]));
    /** @type {Ctx} */
    const ctx = { task, issue, name: o.name, work, index, before, trajectory: o.trajectory, timed, session, take };
    const held = (await o.arm?.ready?.(ctx)) ?? null;
    /** @type {Outcome} */
    let out = held ?? { status: 'abstained', reason: 'the agent left the working tree unchanged', patch: '' };
    if (!held) {
      trajectory = o.trajectory;
      await session('agent', promptOf(issue), o.trajectory);
      const made = await timed('patch', async () => take());
      if (made.trim()) out = o.arm?.after ? await o.arm.after(ctx, made) : { status: 'predicted', reason: null, patch: made };
    }
    ({ status, reason, patch } = out);
    extra = out.extra ?? {};
  } catch (e) {
    reason = /** @type {Error} */ (e).message;
    extra = /** @type {any} */ (e).extra ?? {};
  } finally {
    await timed('cleanup', () => removeTask(o.docker, o.name)).catch((e) => (reason ??= `cleanup: ${e.message}`));
    try {
      fs.rmSync(o.scratch, { recursive: true, force: true });
    } catch (e) {
      reason ??= `scratch ${o.scratch} not removed: ${e.message}`;
    }
  }
  if (status !== 'predicted') patch = '';
  return { patch, record: { ...taskRecord(task, { status, reason, trajectory, patch, steps }), ...extra } };
}

/** An unknown cost (null) makes the task's total unknown, never $0. @param {Task} task @param {{ status: string, reason: string | null, trajectory?: string | null, patch?: string, steps?: Step[] }} o */
function taskRecord(task, { status, reason, trajectory = null, patch = '', steps = [] }) {
  const sum = (/** @type {'seconds' | 'cost_usd' | 'tokens'} */ k) => steps.reduce((/** @type {number | null} */ n, s) => (n === null || s[k] === null ? null : n + s[k]), 0);
  const patch_sha256 = patch ? crypto.createHash('sha256').update(patch).digest('hex') : null;
  return { instance_id: task.instance_id, status, reason, recipe_abstain: task.abstain ?? null, trajectory, patch_sha256, steps, seconds: sum('seconds'), cost_usd: sum('cost_usd'), tokens: sum('tokens') };
}

/** Each task's issue text, read from the set's source; a row whose hidden lists no longer hash as frozen is no issue. @param {any} manifest @param {Task[]} tasks */
async function issuesOf(manifest, tasks, get = fetchJson) {
  const source = await readSource(manifest.source.dataset, manifest.window, get);
  const rows = new Map(source.rows.map((r) => [r.instance_id, r]));
  /** @type {Map<string, string | Error>} */
  const out = new Map();
  for (const t of tasks) {
    const row = rows.get(t.instance_id);
    const now = row && taskEntry(row, t.digest);
    if (!row) out.set(t.instance_id, new Error(`gone from ${manifest.source.dataset}`));
    else if (now.fail_to_pass_sha256 !== t.fail_to_pass_sha256 || now.pass_to_pass_sha256 !== t.pass_to_pass_sha256) out.set(t.instance_id, new Error('its hidden lists drifted from the manifest (rtb-set.mjs --verify)'));
    else if (!String(row.problem_statement ?? '').trim()) out.set(t.instance_id, new Error('the source row has no problem_statement'));
    else out.set(t.instance_id, String(row.problem_statement));
  }
  return out;
}

const fileVersion = () => {
  try {
    return fs.readFileSync(path.join(systemRoot(), 'VERSION'), 'utf8').trim();
  } catch {
    return null;
  }
};

/**
 * @param {{ manifestPath: string, ids?: string[] | null, model: string, effort: string, runs: number, out: string, timeoutSec?: number,
 *   docker?: string, claude?: string, get?: import('./rtb-set.mjs').FetchJson, scratchRoot?: string, now?: () => Date, arm?: Arm }} o
 */
export async function runArm({ manifestPath, ids = null, model, effort, runs, out, timeoutSec = 3600, docker = 'docker', claude = 'claude', get = fetchJson, scratchRoot = os.tmpdir(), now = () => new Date(), arm = { id: ARM } }) {
  const id = arm.id;
  const runFile = path.join(out, 'run.json');
  if (fs.existsSync(runFile)) throw new Error(`${runFile} exists: a run is never written over, name another --out`);
  if (!(Number.isInteger(runs) && runs >= 1)) throw new Error(`--runs is a whole number from 1, not ${runs}`);
  const text = fs.readFileSync(manifestPath, 'utf8');
  const manifest = JSON.parse(text);
  /** @type {Task[]} */
  const tasks = ids ? ids.map((id) => manifest.tasks.find((/** @type {Task} */ t) => t.instance_id === id) ?? (() => { throw new Error(`${id} is not in ${manifestPath}`); })()) : manifest.tasks;
  const issues = await issuesOf(manifest, tasks, get);
  const started = now().toISOString();
  const stamp = started.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const version = await run(claude, ['--version'], { timeoutSec: 60 });
  const report = {
    schema: RUN_SCHEMA,
    arm: id,
    set: manifest.set,
    set_file: manifestPath,
    set_sha256: crypto.createHash('sha256').update(text).digest('hex'),
    started_at: started,
    model,
    effort,
    tasks: tasks.map((t) => t.instance_id),
    config: { file_tools: FILE_TOOLS, container_tool: CONTAINER_TOOL, network: 'none', timeout_sec: timeoutSec, claude_args: claudeArgs({ model, effort, mcpConfig: '<per task>' }), ...arm.config },
    versions: { rt_version: fileVersion(), methodology_version: methodologyVersion(), claude: version.code === 0 ? version.stdout.trim() : null },
    repetitions: /** @type {any[]} */ ([]),
  };
  fs.mkdirSync(out, { recursive: true });
  const save = () => fs.writeFileSync(runFile, `${JSON.stringify(report, null, 2)}\n`);
  for (let k = 1; k <= runs; k++) {
    const runId = `${String(manifest.set).toLowerCase()}-${id.toLowerCase()}-r${k}-${stamp}`;
    const predictions = `${id}.r${k}.predictions.jsonl`;
    const rep = { repetition: k, run_id: runId, model_name_or_path: `rt-arm-${id.toLowerCase()}__${model}__${effort}`, predictions, tasks: /** @type {any[]} */ ([]) };
    report.repetitions.push(rep);
    fs.writeFileSync(path.join(out, predictions), '');
    for (const task of tasks) {
      const issue = issues.get(task.instance_id);
      const trajectory = path.join(out, `${id}.r${k}`, `${task.instance_id}.trajectory.jsonl`);
      const name = `rtb-${id.toLowerCase()}-${crypto.randomBytes(6).toString('hex')}`;
      const skipped = typeof issue === 'string' ? (arm.skip?.(task) ?? null) : null;
      const { patch, record } = typeof issue !== 'string'
        ? { patch: '', record: taskRecord(task, { status: 'failed', reason: `no issue text: ${issue?.message}` }) }
        : skipped
          ? { patch: '', record: taskRecord(task, { status: 'abstained', reason: skipped }) }
          : await runTask(task, issue, { docker, claude, model, effort, timeoutSec, scratch: fs.mkdtempSync(path.join(scratchRoot, `rtb-${id.toLowerCase()}-`)), trajectory, name, arm });
      if (record.trajectory) record.trajectory = path.relative(out, record.trajectory);
      if (patch) fs.appendFileSync(path.join(out, predictions), `${JSON.stringify({ instance_id: task.instance_id, model_name_or_path: rep.model_name_or_path, model_patch: patch })}\n`);
      rep.tasks.push(record);
      save();
    }
  }
  save();
  return report;
}

/**
 * Both arms' command line: the same flags, then the arm's own.
 * @param {string} usage @param {import('node:util').ParseArgsConfig['options']} [own]
 * @param {(a: Record<string, any>) => typeof runArm} [runner]
 */
export async function cli(usage, own = {}, runner = () => runArm) {
  const { values: a } = parseArgs({
    options: { set: { type: 'string' }, tasks: { type: 'string' }, model: { type: 'string' }, effort: { type: 'string' }, runs: { type: 'string', default: '1' }, out: { type: 'string' }, timeout: { type: 'string', default: '3600' }, ...own },
  });
  if (!a.set || !a.out || !a.model || !a.effort) throw new Error(`usage: ${usage}`);
  if (!isModelName(a.model)) throw new Error(`--model is a model name, not ${JSON.stringify(a.model.slice(0, 40))}`);
  if (!isEffort(a.effort)) throw new Error(`--effort is one of ${EFFORTS.join(', ')}, not ${JSON.stringify(a.effort.slice(0, 40))}`);
  const manifestPath = a.set.endsWith('.json') ? path.resolve(a.set) : path.join(HERE, `${a.set}.json`);
  const ids = a.tasks ? a.tasks.split(',').map((s) => s.trim()).filter(Boolean) : null;
  const report = await runner(a)({ manifestPath, ids, model: a.model, effort: a.effort, runs: Number(a.runs), out: path.resolve(a.out), timeoutSec: Number(a.timeout) || 3600 });
  for (const rep of report.repetitions) {
    const count = (/** @type {string} */ s) => rep.tasks.filter((/** @type {any} */ t) => t.status === s).length;
    process.stdout.write(`arm-${report.arm.toLowerCase()}: ${rep.run_id}: ${count('predicted')} predicted, ${count('abstained')} abstained, ${count('failed')} failed -> ${path.join(a.out, rep.predictions)}\n`);
  }
}

if (isMain(import.meta.url)) runMain('arm-a', () => cli('arm-a.mjs --set rtb-1|<manifest.json> --model <m> --effort <e> --runs <k> --out <dir> [--tasks <id,id>] [--timeout 3600]'), { what: 'no run finished' });
