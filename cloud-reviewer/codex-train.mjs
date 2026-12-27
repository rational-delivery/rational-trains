#!/usr/bin/env node
//   node rational-trains/cloud-reviewer/codex-train.mjs --train <issue> (--from <sha> --to <sha> | --prs 459,460 [--to <sha>] | --release <PR>)
//        [--post <issue>] [--parallel 3] [--out <dir>] [--model <m>] [--effort high]
// Codex reviews a whole train at its close-out, read-only, one brief per PR at the end state; posts titles and places only.
// --release: one brief over the release PR's commits after the train's last car merge (#2117).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { buildDiff, buildReleaseDiff, renamesOf } from './lib/diff.mjs';
import { buildPrompt, reviewedSystemFolder, reviewFacts } from './lib/prompt.mjs';
import { checkReport } from './lib/check-quotes.mjs';
import { requestsOf, totalOf, usageOf } from './lib/codex-requests.mjs';
import { knownIssuesOf, NO_PLAN_LOGIN, PLAN_LIMIT } from './lib/ladder.mjs';
import { scrub } from './lib/scrub.mjs';
import { checkTrainArgs, closeoutOff, finishTrain, git, NET, RELEASE_SOURCE, resolveTrain, runTrain, trainFocus, trainFromLog, trainIssueOf } from './lib/train-run.mjs';
import { isMain } from '../lib/main.mjs';
import { CODEX_MODEL } from './lib/served-models.mjs';
import { loadSettings } from '../lib/settings.mjs';
import { methodologyVersion } from '../lib/methodology.mjs';
import { reviewsDir } from '../lib/reviewers.mjs';
import { bqIso, utcMinute } from '../lib/time.mjs';
import { prompt } from '../lib/prompts.mjs';
import { ghRun } from '../quality/gh.mjs';
import { CODEX_RATES_FILE, priceOf, rateWarning as warningOf, readLocal } from '../quality/rates/index.mjs';

export { scrub, scrubPosted } from './lib/scrub.mjs';
export { trainFromLog, renderPr, renderPrPosted, withIds, git } from './lib/train-run.mjs';
export { CODEX_MODEL };

/** train-release.mjs's release commit subject, `v<version> release: …`. */
const RELEASE_SUBJECT = /^v\d[\d.]* release: /;

export function readEvents(text) {
  const commands = [];
  let last = '';
  const turns = [];
  for (const line of text.split('\n')) {
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (e.type === 'item.completed' && e.item?.type === 'command_execution' && e.item.exit_code === 0) commands.push(String(e.item.command ?? ''));
    if (e.type === 'item.completed' && e.item?.type === 'agent_message') last = e.item.text ?? '';
    if (e.type === 'turn.completed' && e.usage) turns.push(usageOf(e.usage));
  }
  return { commands, last, usage: totalOf(turns) };
}

// A changed file is read only by a command that prints its contents: `pwd`, `git status a.js` read nothing.
const READ_VERBS = new Set(['cat', 'sed', 'nl', 'head', 'tail', 'less', 'more', 'bat', 'awk', 'rg', 'grep']);
const LISTING = /\s(--files|--files-with-matches|--files-without-match|--count|--count-matches|--name-only|--quiet|--stats|-[a-zA-Z]*[lLcq][a-zA-Z]*)(\s|=|$)/;
function segments(command) {
  const inner = String(command).match(/-l?c\s+(['"])([\s\S]*)\1\s*$/)?.[2] ?? String(command);
  return inner.split(/;|&&|\|\||\||\n/).map((s) => s.trim()).filter(Boolean);
}
function words(segment) {
  return [...segment.matchAll(/'([^']*)'|"((?:\\.|[^"\\])*)"|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
}
// #2100: these `git show` modes print names and counts, never a file's content.
const SHOW_NAMES = /\s(--name-only|--name-status|--stat|--numstat|--shortstat|--summary|--no-patch|-s)(\s|=|$)/;
// The first positional is a pattern or a program: a search FOR a file's name reads some other file.
const PATTERN_FIRST = new Set(['sed', 'awk', 'rg', 'grep']);
function reads(segment, file) {
  if (!segment.includes(file)) return false;
  const w = words(segment.replace(/^(\w+=\S*\s+)*/, ''));
  let verb = (w[0] ?? '').split('/').pop();
  let args = w.slice(1);
  if (verb === 'git') {
    if (w[1] === 'show') return !SHOW_NAMES.test(segment) && w.slice(2).some((a) => a === file || a.endsWith(`:${file}`));
    if (w[1] !== 'grep' || LISTING.test(segment)) return false;
    verb = 'grep';
    args = w.slice(2);
  }
  if (!READ_VERBS.has(verb) || ((verb === 'rg' || verb === 'grep') && LISTING.test(segment))) return false;
  const positional = [];
  let rest = false;
  for (const a of args) {
    if (rest) positional.push(a);
    else if (a === '--') rest = true;
    else if (!a.startsWith('-')) positional.push(a);
  }
  const paths = PATTERN_FIRST.has(verb) ? positional.slice(1) : positional;
  return paths.some((p) => p === file || p === `./${file}`);
}
export const filesRead = (commands, files, root = null) => {
  const prefix = root ? path.resolve(root) + path.sep : null;
  const local = (c) => (prefix ? c.split(prefix).join('') : c);
  return files.filter((f) => commands.some((c) => segments(local(c)).some((seg) => reads(seg, f))));
};

/** @param {string | null | undefined} text @returns {any[]} */
const eventsOf = (text) =>
  String(text ?? '')
    .split('\n')
    .flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });

/** The first `bwrap:` line a failed command printed, when no command succeeded: Codex's sandbox refused here (#2099). @param {string | null | undefined} stdout */
export function refusalOf(stdout) {
  let line = null;
  for (const e of eventsOf(stdout)) {
    if (e?.type !== 'item.completed' || e.item?.type !== 'command_execution') continue;
    if (e.item.exit_code === 0) return null;
    line ??= String(e.item.aggregated_output ?? e.item.output ?? '').split('\n').map((l) => l.trim()).find((l) => l.startsWith('bwrap:')) ?? null;
  }
  return line == null ? null : scrub(line).slice(0, 160);
}

export const USERNS_SYSCTL = '/proc/sys/kernel/apparmor_restrict_unprivileged_userns';
const PROFILE_FILE = '/etc/apparmor.d/bwrap';
const RELOAD = `sudo apparmor_parser -r ${PROFILE_FILE}`;
export const BWRAP_PROFILE = Object.freeze(['abi <abi/4.0>,', 'include <tunables/global>', 'profile bwrap /usr/bin/bwrap flags=(unconfined) {', '  userns,', '  include if exists <local/bwrap>', '}']);
export const CURE_RISK = 'The risk: with this profile, bwrap can make user namespaces for every local user of this machine, not only for Codex.';

/** @param {string} file */
const readProc = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};
/** @param {(file: string) => string | null} read */
const usernsRestricted = (read) => String(read(USERNS_SYSCTL) ?? '').trim() === '1';
const ANY_HOST = 'bubblewrap must be able to make a user and a network namespace on this host';

/** What cures a refused sandbox, printed for a person and never run: the factory never runs sudo or writes /etc (#2099). @param {string} refusal @param {{ read?: (file: string) => string | null }} [o] */
export function cureOf(refusal, { read = readProc } = {}) {
  if (!usernsRestricted(read)) return `${ANY_HOST}, and here it is refused: ${refusal}`;
  return [
    `This host blocks unprivileged user namespaces (kernel.apparmor_restrict_unprivileged_userns=1), so give /usr/bin/bwrap an AppArmor profile with userns. Write the file ${PROFILE_FILE}:`,
    ...BWRAP_PROFILE,
    `then run ${RELOAD}, then check that codex exec -s read-only reads a file again (the next doctor or deployment check shows it).`,
    CURE_RISK,
  ].join('\n');
}

/** The cure in one line, short enough for an event's detail (200). @param {{ read?: (file: string) => string | null }} [o] */
export const cureLine = ({ read = readProc } = {}) => (usernsRestricted(read) ? `give /usr/bin/bwrap an AppArmor userns profile (doctor.mjs prints it), then ${RELOAD}` : ANY_HOST);

/** @param {string} refusal @param {{ read?: (file: string) => string | null }} [o] */
export const refusedLine = (refusal, o = {}) => `Codex's sandbox is refused (${refusal}); ${cureLine(o)}`;

/**
 * #2100: the one zero-read rule of every Codex runner, by content reads alone (`pwd`, a listing, `git status` read nothing).
 * @param {{ commands: string[], readable?: string[] | null, read?: string[] | null, files?: string[], root?: string | null, stdout?: string, proc?: (file: string) => string | null }} o
 * @returns {string | null} why the run counts as reading nothing, or null
 */
export function readNothing({ commands, readable = null, read = null, files = [], root = null, stdout = '', proc = readProc }) {
  let what;
  if (readable?.length) {
    if (read?.length) return null;
    what = `read none of the ${readable.length} changed file${readable.length > 1 ? 's' : ''}`;
  } else {
    if (filesRead(commands, files, root).length) return null;
    what = 'read no file';
  }
  const refusal = refusalOf(stdout);
  return refusal ? `${what}: ${refusedLine(refusal, { read: proc })}` : what;
}

// A write is kept 30 minutes, OpenAI's default: the CLI asks for no other.
const tokensOf = (usage) => ({ input: Math.max(0, usage.input - usage.cached - (usage.cacheWrite ?? 0)), cache_read: usage.cached, cache_write: { '30m': usage.cacheWrite ?? 0 }, output: usage.output });

/** `usage` is one request's, or a list of them; null with no rate, or for a total that could hold a long-context request. @param {object | null} rates the operator's file, which wins over the catalog */
export function costOf(usage, model, rates) {
  const { usd } = priceOf(Array.isArray(usage) ? usage.map(tokensOf) : tokensOf(usage), model, null, { local: rates });
  return usd == null ? null : Math.round(usd * 1000) / 1000;
}

/**
 * A run's cost from its stream: each request at its own price, from Codex's session file where the total leaves it open.
 * @param {string} stdout @param {{ model: string, rates: object | null, env?: NodeJS.ProcessEnv }} ctx
 * @returns {{ costUsd: number | null, costNote: string | null }} the note says why there is no cost
 */
export function pricedRun(stdout, { model, rates, env = process.env }) {
  const { usage } = readEvents(String(stdout ?? ''));
  // A run that never reported usage (killed) spent tokens all the same: unknown, never 0.
  if (!usage.input && !usage.output) return { costUsd: null, costNote: 'no usage reported' };
  const whole = priceOf(tokensOf(usage), model, null, { local: rates });
  const requests = 'split' in whole ? requestsOf(stdout, usage, env) : null;
  const costUsd = costOf(requests ?? usage, model, rates);
  return { costUsd, costNote: costUsd == null ? `${whole.why}${'split' in whole ? "; Codex's session file gives no requests that add up to it" : ''}` : null };
}

/** pricedRun's cost, with the reason on stderr where there is none. @param {string} who @param {string} stdout @param {Parameters<typeof pricedRun>[1]} ctx */
export function costSaid(who, stdout, ctx) {
  const { costUsd, costNote } = pricedRun(stdout, ctx);
  if (costNote) process.stderr.write(`== ${who}: its cost is unknown: ${costNote}\n`);
  return costUsd;
}

// Codex has a shell even read-only: only what it needs, never the caller's other tokens.
const CODEX_ENV = ['PATH', 'HOME', 'CODEX_HOME', 'OPENAI_API_KEY', 'LANG', 'LC_ALL', 'TERM', 'TMPDIR'];

// A key in the environment pays over the login, so a ChatGPT login gets none (#290); the CLI's other auth variables are never passed.
export function codexEnv(kind, source = process.env) {
  const names = kind === 'chatgpt' ? CODEX_ENV.filter((k) => k !== 'OPENAI_API_KEY') : CODEX_ENV;
  return Object.fromEntries(names.filter((k) => source[k]).map((k) => [k, source[k]]));
}

// The commands the model starts inherit no *KEY* variable on any login, whatever the CLI's own default: rt#291
export const SHELL_POLICY = 'shell_environment_policy.exclude=["*KEY*"]';

const LIMIT_CODE = 'usage_limit_reached';

// The 0.166 CLI sends no code, only this sentence (#2745).
const LIMIT_SENTENCE = /^You[’']ve hit your usage limit/;

/** @param {any} e an `error` or `turn.failed` event @returns {{ resetsAt: string | null } | null} */
function limitIn(e) {
  let hit = LIMIT_SENTENCE.test(e.type === 'error' ? e.message : e.error?.message);
  let resetsAt = null;
  const walk = (value, key) => {
    if (key === 'message') return;
    if (key === 'resets_at') resetsAt ??= bqIso(value);
    if (key === LIMIT_CODE || value === LIMIT_CODE) hit = true;
    if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) walk(v, k);
  };
  walk(e, null);
  return hit ? { resetsAt } : null;
}

/** @returns {{ resetsAt: string | null } | null} the plan's limit: an error event's code, or the CLI's own sentence opening its message; other words, other events and stderr never count */
export function limitOf(stdout) {
  const limits = eventsOf(stdout).filter((e) => e?.type === 'error' || e?.type === 'turn.failed').map(limitIn).filter((l) => l !== null);
  return limits.find((l) => l.resetsAt) ?? limits[0] ?? null;
}

// Read only once the plan's limit is hit; it goes into the retry's environment alone.
export function fallbackKey({ settings = loadSettings } = {}) {
  try {
    return settings().get('openaiApiKey');
  } catch {
    return null;
  }
}

const WINDOW_MS = 5 * 3600_000;
// Loaded at the push: the Gemini job's image holds this file and not the probe.
const notifySh = (line) => import('../quality/probe.mjs').then((m) => m.notifySh(line), () => false);

// The marker is created exclusively, so parallel briefs and other processes in one 5-hour window push once.
export function noticeOnce(line, { dir = reviewsDir(), now = Date.now(), push = notifySh } = {}) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.closeSync(fs.openSync(path.join(dir, `codex-fallback-${Math.floor(now / WINDOW_MS)}.notice`), 'wx'));
  } catch {
    return false;
  }
  return push(line);
}

function codex(prompt, { cwd, out, model, effort, timeoutMs, env }) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn('codex', ['exec', '-s', 'read-only', '-C', cwd, '--json', '-o', path.join(out, 'answer.md'), '-c', `model="${model}"`, '-c', `model_reasoning_effort="${effort}"`, '-c', SHELL_POLICY, '-'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (error) {
      resolve({ code: null, signal: null, error: error.code ?? error.message, stdout: '', stderr: '' });
      return;
    }
    const chunks = [];
    const errs = [];
    let failed = null;
    // A missing binary is a failed review, never a crash that skips the worktree's cleanup.
    child.on('error', (/** @type {NodeJS.ErrnoException} */ error) => {
      failed = error.code ?? error.message;
    });
    child.stdout.on('data', (d) => chunks.push(d));
    child.stderr.on('data', (d) => errs.push(d));
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, error: failed, stdout: Buffer.concat(chunks).toString('utf8'), stderr: Buffer.concat(errs).toString('utf8') });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(prompt);
  });
}

async function planFallback(first, { what, ctx, out, attempt }) {
  const limit = first.error || first.code !== 0 ? limitOf(first.stdout) : null;
  if (!limit) return { run: first, marks: { planLimitHit: false, fallback: false } };
  const key = ctx.perCar ? null : (ctx.fallbackKey ?? fallbackKey)();
  const resets = limit.resetsAt ? ` (it resets ${utcMinute(limit.resetsAt)})` : '';
  const none = ctx.perCar ? "a car's review never retries on the Platform key (#1567)" : 'no fallback key (OPENAI_API_KEY in rational-trains.env)';
  process.stderr.write(`${what}: the plan's usage limit is reached${resets}; ${key ? 'retrying once on the Platform key' : `${none}, so not retried`}\n`);
  const marks = { planLimitHit: true, fallback: Boolean(key), ...(limit.resetsAt ? { resetsAt: limit.resetsAt } : {}) };
  if (!key) return { run: first, marks };
  fs.writeFileSync(path.join(out, 'plan-events.jsonl'), scrub(first.stdout));
  fs.rmSync(path.join(out, 'answer.md'), { force: true });
  const pushed = (ctx.notice ?? noticeOnce)(`codex: the ChatGPT plan's usage limit is reached${resets}; its reviews retry on the Platform key (${what} first)`);
  const run = await attempt({ ...codexEnv('chatgpt'), CODEX_API_KEY: key });
  await pushed;
  return { run, marks: { ...marks, planCostUsd: pricedRun(first.stdout, ctx).costUsd } };
}

export async function runCodex(prompt, { ctx, out, what }) {
  const attempt = (env) => codex(prompt, { cwd: ctx.checkout, out, model: ctx.model, effort: ctx.effort, timeoutMs: ctx.timeoutMs, env });
  const first = await attempt(codexEnv(ctx.login?.kind));
  const { run, marks } = ctx.login?.kind === 'chatgpt' ? await planFallback(first, { what, ctx, out, attempt }) : { run: first, marks: null };
  const notFound = modelNotFoundLine(run);
  if (notFound) process.stderr.write(`${what}: ${notFound}\n`);
  return { run, marks, billing: marks?.fallback ? LOGIN_BILLING['api key'] : ctx.login?.billing, notFound };
}

/** A plan limit not retried, in its gate's words; a car's never is (#1567). @param {{ resetsAt?: string }} marks @param {boolean} [perCar] */
const limitWhy = (marks, perCar) => {
  const resets = marks.resetsAt ? `; it resets ${utcMinute(marks.resetsAt)}` : '';
  return perCar ? `Codex: ${PLAN_LIMIT}${resets}` : `the plan's limit is reached, no fallback key${resets}`;
};

/**
 * A PR with no readable changed file (a deletion, binary or skipped files alone) holds no file to require: there its
 * commands count, as before #2100, and only a run with none reads nothing.
 * @param {{ commands: string[], readable: string[], read: string[], ctx: Record<string, any>, stdout: string }} o
 */
function prReads({ commands, readable, read, ctx, stdout }) {
  const fileReads = readable.length ? read.length : commands.length;
  const nothing = readable.length || !commands.length ? readNothing({ commands, readable, read, files: ctx.allFiles, root: ctx.checkout, stdout, proc: ctx.proc }) : null;
  return { fileReads, nothing };
}

const diffOf = (t, checkout, base) => (t.release ? buildReleaseDiff : buildDiff)(checkout, base, t.merge);

export async function reviewPr(t, ctx) {
  const out = path.join(ctx.out, `pr-${t.pr}`);
  fs.mkdirSync(out, { recursive: true });
  const base = t.base ?? git(ctx.repo, 'rev-parse', `${t.merge}^1`);
  const { diff, included, omitted, skipped, binary } = diffOf(t, ctx.checkout, base);
  const prLine = t.open ? `PR #${t.pr}: ${t.title}` : `PR #${t.pr}, merged as ${t.merge.slice(0, 7)}: ${t.title}`;
  const focus = t.open ? t.focus : trainFocus(ctx.to);
  const method = methodologyVersion();
  const prompt = buildPrompt({ prLine, focus, diff, omitted, skipped, binary, facts: reviewFacts(ctx.repo, base), rt: reviewedSystemFolder(ctx.checkout) });
  fs.writeFileSync(path.join(out, 'prompt.txt'), prompt);
  const started = Date.now();
  const { run, marks, billing, notFound } = await runCodex(prompt, { ctx, out, what: `PR #${t.pr}` });
  fs.writeFileSync(path.join(out, 'events.jsonl'), scrub(run.stdout));
  const ev = readEvents(run.stdout);
  let answer = '';
  try {
    answer = fs.readFileSync(path.join(out, 'answer.md'), 'utf8');
  } catch {
    answer = ev.last;
  }
  answer = scrub(answer).trim();
  fs.writeFileSync(path.join(out, 'answer.md'), answer);
  const atEnd = new Set(ctx.allFiles);
  const readable = included.filter((f) => atEnd.has(f));
  const read = filesRead(ev.commands, readable, ctx.checkout);
  const { fileReads, nothing } = prReads({ commands: ev.commands, readable, read, ctx, stdout: run.stdout });
  let result;
  if (run.error || run.code !== 0 || !answer) {
    const ran = [run.error ? `could not run codex: ${run.error}` : null, run.signal ? `killed by ${run.signal}` : run.code !== 0 && run.code != null ? `exit ${run.code}` : null, notFound ? 'model_not_found' : null, answer ? null : 'empty answer'];
    const why = (marks?.planLimitHit && !marks.fallback ? [limitWhy(marks, ctx.perCar)] : ran).filter(Boolean).join(', ');
    result = { gate: `FAIL (${why})`, kept: [], dropped: [] };
  } else {
    const baseFiles = git(ctx.repo, 'ls-tree', '-r', '-z', '--name-only', '--end-of-options', base).split('\0').filter(Boolean);
    const readBase = (file) => {
      try {
        return execFileSync('git', ['show', `${base}:${file}`], { cwd: ctx.repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
      } catch {
        return null;
      }
    };
    result = checkReport(answer, { root: ctx.checkout, fileReads, allFiles: ctx.allFiles, baseFiles, readBase, renames: renamesOf(ctx.repo, base, t.merge) });
    if (nothing && (!result.gate.startsWith('FAIL') || refusalOf(run.stdout))) result.gate = `FAIL (${nothing})`;
  }
  const summary = {
    pr: t.pr,
    merge: t.merge,
    title: t.title,
    model: ctx.model,
    effort: ctx.effort,
    methodologyVersion: method,
    gate: result.gate,
    kept: result.kept,
    dropped: result.dropped,
    stray: result.stray ?? [],
    knownIssues: knownIssuesOf(answer, result.gate, { changedRead: read.length, readable: readable.length }),
    readable: readable.length,
    changedRead: read.length,
    commands: ev.commands.length,
    usage: ev.usage,
    ...pricedRun(run.stdout, ctx),
    billing,
    ...marks,
    seconds: Math.round((Date.now() - started) / 1000),
    stderrTail: run.code !== 0 ? scrub(run.stderr.split('\n').slice(-15).join('\n')).slice(-2000) : undefined,
  };
  fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify(summary, null, 2));
  process.stderr.write(`PR #${t.pr}: ${summary.gate}, ${summary.kept.length} kept, ${summary.seconds}s\n`);
  return summary;
}

const LOGIN_BILLING = Object.freeze({ chatgpt: 'subscription', 'api key': 'platform key', unknown: 'platform key' });

function loginKind(status) {
  const said = String(status ?? '');
  if (/Logged in using ChatGPT/.test(said)) return 'chatgpt';
  if (/Logged in using an API key/.test(said)) return 'api key';
  return 'unknown';
}

// The status line names the key: it is read for its kind only, never printed or kept.
function loginStatus() {
  const r = spawnSync('codex', ['login', 'status'], { encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'] });
  return r.error || r.status !== 0 ? null : `${r.stdout}\n${r.stderr}`;
}

/**
 * #1567: a car's Codex starts on a confirmed ChatGPT login alone; any other login is its gate's words, and no review runs.
 * @returns {{ login: { kind: string, billing: string }, skip: null } | { login: null, skip: string }}
 */
export function planLogin({ status = loginStatus } = {}) {
  const said = status();
  const kind = said == null ? null : loginKind(said);
  if (kind === 'chatgpt') return { login: { kind, billing: LOGIN_BILLING.chatgpt }, skip: null };
  const why = kind == null ? 'codex is not installed or its login could not be read' : kind === 'api key' ? 'codex is logged in with an API key, and a car is never reviewed on the Platform key' : 'the login status names no ChatGPT plan';
  return { login: null, skip: `FAIL (Codex: ${NO_PLAN_LOGIN}; ${why})` };
}

export function requireCodexLogin({ status = loginStatus, warn = (line) => process.stderr.write(`${line}\n`) } = {}) {
  const said = status();
  if (said == null) throw new Error('codex is not installed or not logged in: `codex login` for a ChatGPT plan, or `codex login --with-api-key` with the OpenAI Platform key');
  const kind = loginKind(said);
  if (kind === 'chatgpt') warn('== codex: logged in with a ChatGPT plan, recorded as subscription; no OpenAI key goes to Codex');
  if (kind === 'unknown') warn('== codex: the login status names neither a ChatGPT plan nor an API key, so this run is recorded as platform key');
  return { kind, billing: LOGIN_BILLING[kind] };
}

/** The operator's own prices, which win over the catalog's for the models they name. */
export const readRates = () => readLocal(CODEX_RATES_FILE);

// The oldest codex-cli that reaches CODEX_MODEL through a ChatGPT login; it moves with the model: rt#393
export const CODEX_MIN_VERSION = '0.166.0';
export const CODEX_UPGRADE = `npm install -g @openai/codex@${CODEX_MIN_VERSION}`;

/** `codex --version`'s words, `codex-cli 0.166.0`, as their version; null when they name none. @param {string | null | undefined} said */
export const codexVersionOf = (said) => /\b\d+\.\d+\.\d+\b/.exec(String(said ?? ''))?.[0] ?? null;

/** @param {string} version @param {string} [min] */
export const codexTooOld = (version, min = CODEX_MIN_VERSION) => {
  const [a, b] = [version, min].map((v) => v.split('.').map(Number));
  const at = a.findIndex((n, i) => n !== b[i]);
  return at >= 0 && a[at] < b[at];
};

function installedVersion() {
  const r = spawnSync('codex', ['--version'], { encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'ignore'] });
  return r.error || r.status !== 0 ? null : codexVersionOf(r.stdout);
}

/** Null unless an error event or stderr says model_not_found, which an old CLI on a ChatGPT login gives. @param {{ stdout: string, stderr: string }} run */
export function modelNotFoundLine(run, { version = installedVersion } = {}) {
  const failed = (/** @type {string} */ line) => {
    try {
      return ['error', 'turn.failed'].includes(JSON.parse(line)?.type) && line.includes('model_not_found');
    } catch {
      return false;
    }
  };
  if (!String(run.stdout ?? '').split('\n').some(failed) && !String(run.stderr ?? '').includes('model_not_found')) return null;
  const v = version();
  return `codex: model_not_found on codex-cli ${v ?? '(its version not read)'}; a CLI older than ${CODEX_MIN_VERSION} cannot reach the model through a ChatGPT login: ${CODEX_UPGRADE}`;
}

/** Said on stderr before a run whose cost will read unknown. @param {string} model @param {object | null} rates */
export const rateWarning = (model, rates) => warningOf(model, rates, CODEX_RATES_FILE);

/** @template T @param {import('../lib/code-host/port.mjs').Result<T>} r @returns {T} */
const hostValue = (r) => {
  if (r.ok) return r.value;
  const refused = /** @type {import('../lib/code-host/port.mjs').Refusal} */ (r);
  throw new Error(`the code host refused ${refused.op}: ${refused.reason.split('\n')[0]}`);
};

/**
 * The release PR's own commits: from the train's last car merge, step 1's --to, to its head.
 * @param {{ pr: number, host: import('../lib/code-host/port.mjs').CodeHost, repo: string }} o
 */
export function resolveRelease({ pr, host, repo }) {
  const view = hostValue(host.view(pr));
  const state = hostValue(host.field(pr, 'state'));
  if (state !== 'OPEN') throw new Error(`PR #${pr} is ${state || 'of no state'}, not open: the release review reads a train's open release PR`);
  if (!/^train\/./.test(view.branch)) throw new Error(`PR #${pr}'s head branch is ${view.branch || '(none)'}, not a train branch (train/…): the release review reads a train's release PR`);
  const target = hostValue(host.field(pr, 'base'));
  git(repo, 'fetch', '--quiet', 'origin', target, view.branch);
  const head = git(repo, 'rev-parse', '--verify', `${view.head}^{commit}`);
  const last = trainFromLog(git(repo, 'log', '--first-parent', '--merges', '--format=%H%x00%s%x00%b%x1e', `origin/${target}..${head}`)).at(-1);
  if (!last) throw new Error(`PR #${pr} holds no car merge (Merge pull request #N) since origin/${target}: there is no train's last merge to review from`);
  // #2186: a car merged after the release commit would otherwise take the release commit out of the brief.
  const firstRelease = git(repo, 'log', '--first-parent', '--reverse', '--format=%H %P%x00%s', `origin/${target}..${head}`)
    .split('\n')
    .map((line) => line.split('\0'))
    .find(([, subject]) => RELEASE_SUBJECT.test(subject ?? ''));
  const base = firstRelease ? firstRelease[0].split(' ')[1] : last.merge;
  const focus = prompt('train/release-focus', { head: head.slice(0, 7), base: base.slice(0, 7) });
  return { train: [{ pr, merge: head, base, title: view.title, open: true, release: true, focus }], to: head };
}

const HARNESS = '_Codex reads with a shell, read-only (`codex exec -s read-only`), in a fresh worktree of the end state._';

/**
 * One brief over the release PR, recorded against the train as a codex-release run.
 * @param {{ pr: number, trainIssue: number, repo: string, host: import('../lib/code-host/port.mjs').CodeHost, out: string, post?: string | null, extra: Record<string, any>, ghPost?: Function, record?: Function, readStore?: Function }} o
 */
export async function releaseReview({ pr, trainIssue, repo, host, out, post = null, extra, ghPost, record, readStore }) {
  const { train, to } = resolveRelease({ pr, host, repo });
  const started = Date.now();
  const results = await runTrain({ repo, to, train, out, parallel: 1, review: reviewPr, extra });
  return finishTrain({ results, to, trainIssue, reviewer: 'codex', source: RELEASE_SOURCE, model: extra.model, effort: extra.effort, title: `Codex release review (${extra.model}, ${extra.effort})`, letter: 'C', harnessLine: HARNESS, out, post, started, ghPost, record, readStore });
}

/** @param {{ release?: string, train?: string, from?: string, prs?: string }} a @returns {{ pr: number, train: number }} */
export function releaseArgs(a) {
  const [pr, train] = [Number(a.release), Number(a.train)];
  if (!(Number.isInteger(pr) && pr > 0)) throw new Error(`--release is the release PR's number, not "${a.release}"`);
  if (!(Number.isInteger(train) && train > 0)) throw new Error('--release takes --train <the train issue>: the review is recorded against it, and the queue reads it there');
  if (a.from || a.prs) throw new Error('--release reads its own range: give neither --from nor --prs');
  return { pr, train };
}

async function main() {
  const off = closeoutOff('codex');
  if (off) return void process.stdout.write(`${off}\n`);
  const { values: a } = parseArgs({
    options: {
      train: { type: 'string' },
      from: { type: 'string' },
      to: { type: 'string' },
      prs: { type: 'string' },
      release: { type: 'string' },
      post: { type: 'string' },
      parallel: { type: 'string', default: '3' },
      out: { type: 'string' },
      model: { type: 'string', default: CODEX_MODEL },
      effort: { type: 'string', default: 'high' },
      timeout: { type: 'string', default: '1800' },
    },
  });
  const release = a.release ? releaseArgs(a) : null;
  const named = release ? release.train : checkTrainArgs(a);
  const login = requireCodexLogin();
  const repo = git(process.cwd(), 'rev-parse', '--show-toplevel');
  execFileSync('git', ['fetch', '--quiet', 'origin'], { cwd: repo, ...NET });

  const out = a.out ?? fs.mkdtempSync(path.join(os.tmpdir(), 'codex-train-'));
  fs.mkdirSync(out, { recursive: true });
  const rates = readRates();
  const unpriced = rateWarning(a.model, rates);
  if (unpriced) process.stderr.write(`${unpriced}\n`);
  const extra = { model: a.model, effort: a.effort, timeoutMs: Number(a.timeout) * 1000, rates, login };
  if (release) {
    // Loaded here: the Gemini job's image holds this file and not the code host's adapter.
    const { githubHost } = await import('../lib/code-host/github/pr.mjs');
    const host = githubHost({ sh: (_cmd, args) => ghRun(args, NET) });
    const done = await releaseReview({ pr: release.pr, trainIssue: release.train, repo, host, out, post: a.post, extra });
    return void process.stdout.write(JSON.stringify({ kind: 'codex-release-review', ...done }) + '\n');
  }
  const { train, to } = resolveTrain(a, repo);
  const trainIssue = await trainIssueOf(named, train);
  const started = Date.now();
  const results = await runTrain({ repo, to, train, out, parallel: a.parallel, review: reviewPr, extra });
  const done = await finishTrain({
    results,
    to,
    trainIssue,
    reviewer: 'codex',
    source: 'codex-train',
    model: a.model,
    effort: a.effort,
    title: `Codex train review (${a.model}, ${a.effort})`,
    letter: 'C',
    harnessLine: HARNESS,
    out,
    post: a.post,
    started,
  });
  process.stdout.write(JSON.stringify({ kind: 'codex-train-review', ...done }) + '\n');
}

if (isMain(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`codex-train: ${error.message}\n`);
    process.exit(1);
  });
}
