#!/usr/bin/env node
//   node rational-trains/cloud-reviewer/claude-pr.mjs --pr 479 [--car 478] [--reviewer deepseek|kimi] [--focus "..."] [--out <dir>]
// Sonnet (the gate), or DeepSeek or Kimi (never gating), reviews an open PR's pushed head with Read, Grep, Glob alone.
// A refusal or an outside reviewer's no-review ends "claude-pr: no review ran (exit 1)"; Sonnet's FAIL is its gate.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { parseArgs } from 'node:util';
import { changedReads, checkReport } from './lib/check-quotes.mjs';
import { failureOf, QUOTA_MARK, reviewHappened } from './lib/ladder.mjs';
import { scrub } from './codex-train.mjs';
import { BILLING as PLATFORM_KEY, cleanWith, costOf, effortDefault, LoginError, noteNoReview, ratesFile, ratesShown, readKey, readRates } from './lib/deepseek.mjs';
import { keepPerHead, withPrCheckout } from './lib/pr-checkout.mjs';
import { reviewLocal } from './lib/local-review.mjs';
import { readGate, thinRead } from './lib/read-gate.mjs';
import { isMain, runMain } from './lib/main.mjs';
import { qualityOff, record } from '../quality/record.mjs';
import { reviewEvent, reviewRunRows } from '../quality/reviews.mjs';
import { envelope } from '../lib/result-file.mjs';
import { carIssueOf, withCarIssue } from '../lib/car-issue.mjs';
import { carriedBy, ownProvenance } from '../lib/provenance.mjs';
import { putResult } from '../lib/inbox.mjs';
import { claudeToRun, repoOf } from '../lib/config.mjs';
import { refreshTrainStatus } from '../quality/refresh.mjs';
import { readClock, sleptDuring, sleptText } from '../train/host-clock.mjs';
import { EFFORTS, isEffort, isModelName, reviewEffortOf } from '../train/settings.mjs';
import { accessName, API_KEY, claudeAccess, ENV_FILE, loadSettings } from '../lib/settings.mjs';
import { BILLING, REVIEWER_KEYS } from '../lib/reviewers.mjs';
import { durationOf, superviseGroup, tiedTo } from '../lib/supervise.mjs';
import { reviewerSetting, reviewerWhole } from './lib/reviewer-settings.mjs';
import { servedBy } from './lib/served-models.mjs';
import { noRateOf, rateOf } from '../quality/rates/index.mjs';
import { lockedFocus } from '../train/queue-locked-tests.mjs';
import { issueOfPr } from '../train/queue-notes.mjs';

export const TOOLS = ['Read', 'Grep', 'Glob'];

export const DEEPSEEK_ENDPOINT = 'https://api.deepseek.com/anthropic';
// Constants, never settings: a setting could send the key elsewhere.
export const KIMI_ENDPOINT = 'https://api.moonshot.ai/anthropic';
export const ENDPOINTS = Object.freeze({ deepseek: DEEPSEEK_ENDPOINT, kimi: KIMI_ENDPOINT });
// Every tier Claude Code may call: a tier left unset fails silently.
export const MODEL_TIERS = Object.freeze(['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL']);

export const PATHS = {
  sonnet: { key: 'sonnet', model: reviewerSetting('RT_SONNET_MODEL'), billing: BILLING.sonnet },
  deepseek: { key: 'deepseek_agentic', model: reviewerSetting('RT_DEEPSEEK_MODEL'), billing: BILLING.deepseek_agentic },
  kimi: { key: 'kimi_agentic', model: reviewerSetting('RT_KIMI_MODEL'), billing: PLATFORM_KEY },
};
export const HARNESS = 'agentic';

export const SONNET_TIMEOUT_SECONDS = reviewerWhole('RT_SONNET_TIMEOUT_SECONDS');
export const DEEPSEEK_TIMEOUT_SECONDS = reviewerWhole('RT_DEEPSEEK_TIMEOUT_SECONDS');
// Kimi's guard against a runaway bill: the CLI's --max-budget-usd is priced at Anthropic's rates.
export const KIMI_TIMEOUT_SECONDS = reviewerWhole('RT_KIMI_TIMEOUT_SECONDS');
const TIMEOUTS = { sonnet: SONNET_TIMEOUT_SECONDS, deepseek: DEEPSEEK_TIMEOUT_SECONDS, kimi: KIMI_TIMEOUT_SECONDS };

export { servedBy };

// A Claude name only: any other is served as flash, silently, under a name that says something else.
export function deepseekModel(alias) {
  if (!/^claude-[a-z0-9.-]+$/i.test(String(alias ?? ''))) throw new Error(`--model for DeepSeek is a Claude name its endpoint maps (claude-opus-* is deepseek-v4-pro), not ${alias}`);
  return servedBy(alias);
}

export const SONNET_ENV = ['PATH', 'HOME', 'USER', 'LOGNAME', 'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN', 'XDG_CONFIG_HOME', 'LANG', 'LC_ALL', 'TERM', 'TMPDIR'];
export const DEEPSEEK_ENV = ['PATH', 'LANG', 'LC_ALL', 'TERM', 'TMPDIR'];
// Variables that choose a provider, a model or a credential: never passed on from a shell.
const PROVIDER = /^(ANTHROPIC_|CLAUDE_CODE_USE_|CLAUDE_CODE_OAUTH|AWS_BEARER_TOKEN_BEDROCK$)/;

const pick = (parent, names) => Object.fromEntries(names.filter((k) => parent[k]).map((k) => [k, parent[k]]));

/** RT_CLAUDE_ACCESS as this run's loader reads it. @param {NodeJS.ProcessEnv} [env] */
export const accessOf = (env = process.env) => claudeAccess(loadSettings({ env }));

// Built from nothing, never the parent's minus some. An outside reviewer never gets CLAUDE_CODE_OAUTH_TOKEN (an
// Anthropic credential to a third party); Sonnet never gets ANTHROPIC_BASE_URL or a token (another provider as Sonnet).
export function childEnv(reviewer, parent = process.env, { key = null, home = null, model = null, settings = null } = {}) {
  if (reviewer === 'sonnet') {
    const s = settings ?? loadSettings({ env: parent });
    if (claudeAccess(s) !== API_KEY) return pick(parent, SONNET_ENV);
    const apiKey = s.get('anthropicApiKey');
    if (!apiKey) throw new Error(`RT_CLAUDE_ACCESS=api-key, and the loader finds no ANTHROPIC_API_KEY: put it in ${ENV_FILE}`);
    return { ...pick(parent, SONNET_ENV.filter((k) => k !== 'CLAUDE_CODE_OAUTH_TOKEN')), ANTHROPIC_API_KEY: apiKey };
  }
  if (Object.hasOwn(ENDPOINTS, reviewer)) {
    const who = reviewer === 'kimi' ? 'Kimi' : 'DeepSeek';
    if (typeof key !== 'string' || !key) throw new Error(`${who}'s child needs its key`);
    if (typeof home !== 'string' || !path.isAbsolute(home)) throw new Error(`${who}'s child needs a fresh home of its own`);
    if (reviewer === 'kimi' && !isModelName(model)) throw new Error("Kimi's child needs the model every tier is set to");
    return {
      ...pick(parent, DEEPSEEK_ENV),
      HOME: home,
      CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
      ANTHROPIC_BASE_URL: ENDPOINTS[reviewer],
      ANTHROPIC_AUTH_TOKEN: key,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      ...(reviewer === 'kimi' ? Object.fromEntries(MODEL_TIERS.map((tier) => [tier, model])) : {}),
    };
  }
  throw new Error(`no such reviewer: ${reviewer}`);
}

// The last check before a spawn, whoever built the environment: one that mixes the providers never starts.
export function checkEnv(reviewer, env, access = null) {
  const bad = (why) => {
    throw new Error(`refused before the run: ${reviewer}'s environment ${why} (#1020)`);
  };
  if (reviewer === 'sonnet') {
    const own = (access ?? accessOf()) === API_KEY ? 'ANTHROPIC_API_KEY' : 'CLAUDE_CODE_OAUTH_TOKEN';
    for (const k of Object.keys(env)) if (PROVIDER.test(k) && k !== own) bad(`has ${k}`);
    if (own === 'ANTHROPIC_API_KEY' && !env.ANTHROPIC_API_KEY) bad('has no ANTHROPIC_API_KEY, which RT_CLAUDE_ACCESS=api-key runs on');
    return env;
  }
  if (!Object.hasOwn(ENDPOINTS, reviewer)) bad('is of no reviewer this runner knows');
  if (env.ANTHROPIC_BASE_URL !== ENDPOINTS[reviewer]) bad(`has ANTHROPIC_BASE_URL ${env.ANTHROPIC_BASE_URL ?? '(none)'}, not ${reviewer}'s endpoint`);
  if (!env.ANTHROPIC_AUTH_TOKEN) bad('has no ANTHROPIC_AUTH_TOKEN');
  const tiers = reviewer === 'kimi' ? MODEL_TIERS : [];
  for (const k of Object.keys(env)) if (PROVIDER.test(k) && !['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', ...tiers].includes(k)) bad(`has ${k}`);
  if (tiers.length && !(isModelName(env.ANTHROPIC_MODEL) && tiers.every((k) => env[k] === env.ANTHROPIC_MODEL))) bad(`does not set every model tier to one model (${tiers.join(', ')})`);
  if (!env.HOME || path.resolve(env.HOME) === path.resolve(os.homedir())) bad("has the operator's own HOME, where the stored login is");
  const config = env.CLAUDE_CONFIG_DIR ? path.relative(env.HOME, env.CLAUDE_CONFIG_DIR) : '..';
  if (config.startsWith('..') || path.isAbsolute(config)) bad(`has CLAUDE_CONFIG_DIR ${env.CLAUDE_CONFIG_DIR ?? '(none)'} outside its own home`);
  return env;
}

/**
 * At the operator's rates file or the catalog, never the CLI's total_cost_usd (Anthropic's list price for the alias).
 * Each model priced as the one the endpoint served; a part that cannot be priced makes the whole unknown, never $0.
 * @param {{ usage?: Record<string, number> | null, byModel?: Record<string, any>[] } | null | undefined} ev
 * @param {{ rates: object | null, at: string, alias: string, served?: (alias: string) => string, shown?: string }} o
 */
export function priceAgentic(ev, { rates, at, alias, served = servedBy, shown = '~/.config/deepseek-rates.json' }) {
  const parts = ev?.byModel?.length ? ev.byModel : ev?.usage ? [{ alias, ...ev.usage }] : [];
  // The rates of the model the run asked for: a run's side calls are the same provider's, at the same file or catalog.
  const own = rateOf(served(alias), { local: rates }).rate;
  const ratesRead = own ? { read: own.checked, source: own.source } : null;
  const unknown = (costNote) => ({ costUsd: null, pricedAt: null, costNote, rates: ratesRead });
  if (!parts.length) return unknown('no usage reported');
  let usd = 0;
  let window = null;
  for (const p of parts) {
    const model = served(p.alias);
    const priced = costOf({ cached: p.cached, cacheMiss: p.input - p.cached, cacheWrite: p.cacheWrite, output: p.output }, model, rates, at);
    if (!priced) return unknown(noRateOf(model, rates, shown) ?? 'the rates cannot price this run');
    usd += priced.usd;
    window = priced.window;
  }
  return { costUsd: Math.round(usd * 1000) / 1000, pricedAt: window, costNote: null, rates: ratesRead };
}

/**
 * The result event's whole usage: per-message events miss the output. Never total_cost_usd.
 * @param {{ usage?: object | null }} ev
 * @param {{ rates: object | null, at: string, model: string, shown?: string }} options
 */
export const priceKimi = (ev, { rates, at, model, shown = ratesShown('kimi') }) => priceAgentic({ usage: ev?.usage }, { rates, at, alias: model, served: (name) => name, shown });

/** DeepSeek's or Kimi's run as the PR path and reviewLocal both price it, the CLI's figure kept apart. #864 */
export const priceOutside = (reviewer, ev, { rates, at, model }) => ({
  ...(reviewer === 'deepseek' ? priceAgentic(ev, { rates, at, alias: model }) : priceKimi(ev, { rates, at, model })),
  cliListCostUsd: ev.costUsd,
});

export function claudeArgs({ model, effort }) {
  return ['-p', '--model', model, '--effort', effort, '--safe-mode', '--restricted', '--tools', TOOLS.join(','), '--strict-mcp-config', '--no-session-persistence', '--output-format', 'stream-json', '--verbose'];
}

function resultText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((c) => (c?.type === 'text' && typeof c.text === 'string' ? c.text : '')).join('\n');
}

function filesIn(root) {
  const isFile = new Map();
  return (rel) => {
    if (!isFile.has(rel)) {
      let yes = false;
      try {
        yes = fs.statSync(path.resolve(root, rel)).isFile();
      } catch {
      }
      isFile.set(rel, yes);
    }
    return isFile.get(rel);
  };
}

// A match is `path:line:text`, a context line `path-line-text` (`path-text` with -n off). A prefix counts only when it
// is a file in the checkout, so "No matches found" names nothing; a path holding a colon is not recognised.
function shownBy(isFile, local) {
  const file = (prefix) => {
    const rel = local(prefix);
    return rel && isFile(rel) ? rel : null;
  };
  return (text, numbered = true) => {
    const files = new Set();
    const cut = numbered ? /-(?=\d+-)/g : /-/g;
    for (const line of String(text ?? '').split('\n')) {
      const colon = line.indexOf(':', 1);
      let rel = colon > 0 ? file(line.slice(0, colon)) : null;
      // The longest prefix that is a file: `run-12-e2e.js-3-…` is that file, not a file named `run`.
      if (!rel) {
        const head = colon > 0 ? line.slice(0, colon) : line;
        for (const m of head.matchAll(cut)) rel = file(head.slice(0, m.index)) ?? rel;
      }
      if (rel) files.add(rel);
    }
    return files;
  };
}

export function readClaudeEvents(text, root) {
  const events = claudeEvents(root);
  for (const line of String(text ?? '').split('\n')) events.line(line);
  return events.finish();
}

/**
 * The read gate's evidence, kept line by line as the stream comes, so a bounded tail of the raw output loses none of
 * it (#1587, G7): a content Grep's output is reduced to the files it names when its result lands.
 * @param {string} root
 */
function claudeEvents(root) {
  const s = { calls: new Map(), failed: new Set(), done: new Set(), outputs: new Map(), last: '', result: null, retries: [] };
  const paths = pathsUnder(root);
  const said = (c) => {
    if (c.type === 'tool_use') s.calls.set(c.id, { name: c.name, input: c.input ?? {} });
    else if (c.type === 'text' && c.text?.trim()) s.last = c.text;
  };
  const answered = (c) => {
    (c.is_error ? s.failed : s.done).add(c.tool_use_id);
    const call = s.calls.get(c.tool_use_id);
    if (!call) s.outputs.set(c.tool_use_id, resultText(c.content));
    else if (grepsContent(call)) s.outputs.set(c.tool_use_id, paths.shown(resultText(c.content), call.input['-n'] !== false));
  };
  const line = (/** @type {string} */ text) => {
    const e = eventOf(text);
    const content = Array.isArray(e?.message?.content) ? e.message.content : [];
    if (e?.type === 'assistant') content.forEach(said);
    else if (e?.type === 'user') content.filter((c) => c.type === 'tool_result').forEach(answered);
    else if (e?.type === 'result') s.result = e;
    else if (e?.type === 'system' && e.subtype === 'api_retry') s.retries.push({ attempt: Number(e.attempt), status: Number(e.error_status) || null });
  };
  return { line, finish: () => evidenceOf(s, paths) };
}

const grepsContent = (call) => call?.name === 'Grep' && call.input.output_mode === 'content';

/** @param {string} text */
function eventOf(text) {
  if (!text.trim().startsWith('{')) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** @param {string} root */
function pathsUnder(root) {
  let real = root;
  try {
    real = fs.realpathSync(root);
  } catch {
  }
  const local = (p) => {
    if (typeof p !== 'string' || !p) return null;
    for (const r of new Set([root, real])) {
      const rel = path.isAbsolute(p) ? path.relative(r, p) : path.normalize(p);
      // Outside the root is ".." or "../…"; a file named "..foo" is inside.
      if (rel && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)) return rel.split(path.sep).join('/');
    }
    return null;
  };
  const isFile = filesIn(root);
  return { local, isFile, shown: shownBy(isFile, local) };
}

function readOf({ calls, failed, done, outputs }, { local, isFile, shown }) {
  const read = new Set();
  for (const [id, call] of calls) {
    if (!done.has(id) || failed.has(id)) continue;
    // Only a content Grep shows a file's text; one over a folder read exactly the files its output names.
    const content = grepsContent(call);
    const file = call.name === 'Read' ? local(call.input.file_path) : content ? local(call.input.path) : null;
    if (file) read.add(file);
    if (!content || (file && isFile(file))) continue;
    const output = outputs.get(id);
    for (const f of typeof output === 'string' ? shown(output, call.input['-n'] !== false) : (output ?? [])) read.add(f);
  }
  return [...read];
}

const usageOf = (u) => ({
  input: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0),
  cached: u.cache_read_input_tokens ?? 0,
  cacheWrite: u.cache_creation_input_tokens ?? 0,
  output: u.output_tokens ?? 0,
  ...(typeof u.output_tokens_details?.thinking_tokens === 'number' ? { thinking: u.output_tokens_details.thinking_tokens } : {}),
});

/** @param {Record<string, number> | null | undefined} m @param {string} key */
const tokensOf = (m, key) => m?.[key] ?? 0;

const modelUsageOf = ([alias, m]) => ({
  alias,
  input: tokensOf(m, 'inputTokens') + tokensOf(m, 'cacheCreationInputTokens') + tokensOf(m, 'cacheReadInputTokens'),
  cached: tokensOf(m, 'cacheReadInputTokens'),
  cacheWrite: tokensOf(m, 'cacheCreationInputTokens'),
  output: tokensOf(m, 'outputTokens'),
});

const errorOf = (result) => (!result ? 'no result event' : result.is_error || result.subtype !== 'success' ? `${String(result.subtype ?? 'error')}${result.api_error_status ? ` (API ${result.api_error_status})` : ''}` : null);

function evidenceOf(s, paths) {
  const { calls, failed, done, last, result, retries } = s;
  return {
    read: readOf(s, paths),
    calls: calls.size,
    succeeded: [...calls.keys()].filter((id) => done.has(id) && !failed.has(id)).length,
    answer: result && typeof result.result === 'string' ? result.result : last,
    error: errorOf(result),
    usage: result?.usage ? usageOf(result.usage) : null,
    byModel: Object.entries(result?.modelUsage ?? {}).map(modelUsageOf),
    costUsd: typeof result?.total_cost_usd === 'number' ? Math.round(result.total_cost_usd * 1000) / 1000 : null,
    turns: result?.num_turns ?? null,
    attempts: attemptsOf(retries, result),
  };
}

/** #736: each try's API status, the last one the result's; complete only when the retries number 1..n with no gap. */
export function attemptsOf(retries, result) {
  const status = Number(result?.api_error_status) || null;
  const failedAt = result && (result.is_error || result.subtype !== 'success');
  const tries = [...retries.map((r) => r.status), ...(result ? [failedAt ? status : 200] : [])];
  const complete = Boolean(result) && retries.length > 0 && retries.every((r, i) => r.attempt === i + 1);
  return { status: failedAt ? status : null, tries, complete };
}

export const persistent429 = (attempts) => Boolean(attempts?.complete) && attempts.status === 429 && attempts.tries.every((s) => s === 429);

/** The raw output kept for diagnosis, per stream: its tail. The evidence is parsed apart from it, whole. */
const TAIL_BYTES = Object.freeze({ stdout: 4 * 1024 * 1024, stderr: 256 * 1024 });
const LINE_BYTES = 64 * 1024 * 1024;

/** The last `cap` bytes of a stream, and how many it carried. @param {number} cap */
function tailOf(cap) {
  const chunks = [];
  let kept = 0;
  let bytes = 0;
  return {
    push(/** @type {Buffer} */ d) {
      bytes += d.length;
      chunks.push(d);
      kept += d.length;
      while (kept - chunks[0].length >= cap) kept -= chunks.shift().length;
    },
    done: () => ({ text: Buffer.concat(chunks).subarray(Math.max(0, kept - cap)).toString('utf8'), bytes, cut: bytes > cap }),
  };
}

/**
 * Claude Code in a process group of its own (lib/supervise.mjs): TERM to the whole group at the deadline, KILL after
 * the grace. `events` is the stream's evidence, parsed line by line; `stdout` and `stderr` are bounded tails.
 */
export function runClaude(prompt, { reviewer, cwd, args, env, timeoutMs, graceMs = 5000, tailBytes = TAIL_BYTES }) {
  try {
    if (!(Number.isFinite(timeoutMs) && timeoutMs > 0)) throw new Error(`runClaude: timeoutMs is a number of milliseconds above 0, not ${timeoutMs}`);
    checkEnv(reviewer, env);
  } catch (error) {
    return Promise.reject(error);
  }
  return new Promise((resolve) => {
    let run;
    try {
      // #2400: the child's PATH, as a bare spawn searched; the operator's HOME, where Desktop keeps its CLI, never a reviewer's own
      run = superviseGroup(claudeToRun({ ...process.env, PATH: env?.PATH ?? process.env.PATH }), args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], limitMs: timeoutMs, graceMs });
    } catch (error) {
      resolve({ code: null, signal: null, error: error.code ?? error.message, stdout: '', stderr: '' });
      return;
    }
    watchClaude(run, { prompt, cwd, tailBytes }, resolve);
  });
}

/** @param {ReturnType<typeof superviseGroup>} run @param {{ prompt: string, cwd: string, tailBytes: { stdout: number, stderr: number } }} o @param {(result: object) => void} resolve */
function watchClaude({ child, pgid, state }, { prompt, cwd, tailBytes }, resolve) {
  const release = pgid ? tiedTo(pgid) : () => {};
  const out = tailOf(tailBytes.stdout);
  const err = tailOf(tailBytes.stderr);
  const lines = linesTo(claudeEvents(cwd));
  let failed = null;
  child.on('error', (/** @type {NodeJS.ErrnoException} */ error) => {
    failed = error.code ?? error.message;
  });
  child.stdout?.on('data', (d) => {
    out.push(d);
    lines.write(d);
  });
  child.stderr?.on('data', (d) => err.push(d));
  child.on('close', (code, signal) => {
    release();
    const { events, overlongLines } = lines.end();
    const [o, e] = [out.done(), err.done()];
    resolve({ code, signal, error: failed, timedOut: state.timedOut, stdout: o.text, stderr: e.text, events, capture: { stdoutBytes: o.bytes, stderrBytes: e.bytes, cut: o.cut || e.cut, overlongLines } });
  });
  child.stdin?.on('error', () => {});
  child.stdin?.end(prompt);
}

/** Complete lines of a byte stream into `events`; a line past LINE_BYTES is dropped and counted. @param {ReturnType<typeof claudeEvents>} events */
function linesTo(events) {
  const decoder = new StringDecoder('utf8');
  let pending = '';
  let overlong = 0;
  const take = (/** @type {string} */ text) => {
    const parts = (pending + text).split('\n');
    pending = /** @type {string} */ (parts.pop());
    for (const l of parts) events.line(l);
    if (pending.length > LINE_BYTES) [pending, overlong] = ['', overlong + 1];
  };
  return {
    write: (/** @type {Buffer} */ d) => take(decoder.write(d)),
    end() {
      take(decoder.end());
      events.line(pending);
      return { events: events.finish(), overlongLines: overlong };
    },
  };
}

/** The evidence of a run: parsed as it came, or from its text for a stand-in that gives only that. @param {{ stdout?: string, events?: ReturnType<typeof readClaudeEvents> }} run @param {string} root */
export const eventsOf = (run, root) => run.events ?? readClaudeEvents(run.stdout, root);

export { changedReads };

export const defaultEffort = (reviewer) => (Object.hasOwn(ENDPOINTS, reviewer) ? effortDefault(reviewer) : reviewEffortOf());
export const cleanerOf = (reviewer, key) => (Object.hasOwn(ENDPOINTS, reviewer) ? cleanWith(key) : scrub);

/** @template T @param {string} reviewer @param {(home: string | null) => Promise<T>} fn @returns {Promise<T>} */
export async function inHome(reviewer, fn) {
  let home = null;
  try {
    if (Object.hasOwn(ENDPOINTS, reviewer)) home = fs.mkdtempSync(path.join(os.tmpdir(), `${PATHS[reviewer].key.replace('_', '-')}-`));
    return await fn(home);
  } finally {
    if (home) fs.rmSync(home, { recursive: true, force: true });
  }
}

export function settledRun(reviewer, { model = PATHS[reviewer].model, effort = defaultEffort(reviewer) } = {}) {
  if (reviewer === 'deepseek') deepseekModel(model);
  const key = Object.hasOwn(ENDPOINTS, reviewer) ? readKey({ provider: reviewer }) : null;
  const timeoutMs = Number(TIMEOUTS[reviewer]) * 1000;
  return { model, effort, clean: cleanerOf(reviewer, key), run: (prompt, cwd) => inHome(reviewer, (home) => runClaude(prompt, { reviewer, cwd, args: claudeArgs({ model, effort }), env: childEnv(reviewer, process.env, { key, home, model }), timeoutMs })) };
}

/** #2108: a run that opened none of its changed files says so, whatever else it opened. @param {string} gate */
const failedOtherwise = (gate) => gate.startsWith('FAIL') && !/without reading any file/.test(gate);

export function gateRun({ run, ev, answer, readable, read, checkout, allFiles, baseFiles, readBase, renames = {} }) {
  if (run.error || run.code !== 0 || ev.error || !answer) {
    const why = [run.error ? `could not run claude: ${run.error}` : null, run.timedOut ? 'timed out' : null, run.signal ? `killed by ${run.signal}` : run.code !== 0 && run.code != null ? `exit ${run.code}` : null, ev.error && !run.signal ? `result: ${ev.error}` : null, persistent429(ev.attempts) ? `${QUOTA_MARK} (${ev.attempts.tries.length})` : null, answer ? null : 'empty answer'].filter(Boolean).join(', ');
    return { gate: `FAIL (${why})`, kept: [], dropped: [], stray: [] };
  }
  const result = checkReport(answer, { root: checkout, fileReads: readable.length ? read.length : ev.succeeded, allFiles, baseFiles, readBase, renames });
  if (readable.length && !read.length && !failedOtherwise(result.gate)) result.gate = `FAIL (read none of the ${readable.length} changed file${readable.length > 1 ? 's' : ''})`;
  return result;
}

const READ_NOTHING = /^FAIL \((reviewed without reading any file|read none of the \d+ changed files?)\)$/;

/** The car as the queue reads it, its branch first. @param {string | undefined} focus @param {{ branch: string, title: string }} pr @param {Parameters<typeof lockedFocus>[1]} [o] */
export const withLockedTest = async (focus, pr, o) => [focus, await lockedFocus(issueOfPr(pr), o)].filter(Boolean).join('. ') || undefined;

/** The focus a re-run takes: the changed files named, after the caller's own focus. @param {string[]} files @param {string} [focus] */
export const readFocus = (files, focus) => `${focus ? `${focus}. ` : ''}Open each changed file with Read before you judge it: ${files.slice(0, 20).join(', ')}${files.length > 20 ? `, and ${files.length - 20} more` : ''}`;

/**
 * #1108: a Sonnet round that read none of its changed files runs once more, its focus naming them, before it is
 * recorded; #1136: so does one that read under the gate's share, its focus naming the unread, and its read is
 * both tries' (#1544). Never a third run.
 * @template {{ gate: string, readable: number, changedRead: number, changedFiles?: string[], unread?: string[], knownIssues?: string[], costUsd?: number | null, seconds?: number, usage?: object | null, ev?: Record<string, any> }} R
 * @param {(focus: string | undefined) => Promise<R>} review
 * @param {{ reviewer: string, focus?: string, gate?: import('./lib/read-gate.mjs').ReadGate | null, say?: (line: string) => void }} o
 * @returns {Promise<R & { rerun?: { gate: string, costUsd: number | null, seconds: number | null, thin?: object } }>}
 */
export async function reviewReading(review, { reviewer, focus, gate = null, say = (line) => process.stderr.write(`${line}\n`) }) {
  const first = await review(focus);
  const none = readNothing(reviewer, first);
  const thin = none ? null : thinFirst(reviewer, first, gate);
  if (!none && !thin) return first;
  const files = thin ? first.unread : first.changedFiles;
  say(thin ? `== read ${thin.read} of ${thin.of} changed files (${thin.percent}%), under RT_REVIEW_MIN_READ_PERCENT (${thin.minPercent}): run once more with --focus naming the unread (${files.length}) (#1136)` : `== ${first.gate}: run once more with --focus naming the changed files (${files.length}) (#1108)`);
  const again = await review(readFocus(files, focus));
  const rerun = { gate: first.gate, costUsd: first.costUsd ?? null, seconds: first.seconds ?? null, ...(thin ? { thin } : {}) };
  // #1136: a thin first run was a review: its findings are kept, and it stands when the re-run did not review.
  const kept = thin && reviewHappened(again.gate, again) ? withFindingsOf(first, again) : thin ? first : again;
  return { ...kept, ...(thin ? readByBoth(first, again) : {}), ...usedByBoth(first, again, kept), costUsd: bothCosts(first.costUsd, again.costUsd), rerun };
}

/** #1828: a re-run's calls, turns and tokens are both tries', as its cost is. @param {{ ev?: Record<string, any> }} first @param {{ ev?: Record<string, any> }} again @param {{ ev?: Record<string, any> }} kept */
function usedByBoth(first, again, kept) {
  if (!first.ev || !again.ev) return {};
  const [a, b] = [first.ev.usage, again.ev.usage];
  const usage = a && b ? Object.fromEntries(Object.keys(a).map((k) => [k, sum(a[k], b[k])]).filter(([, n]) => n != null)) : null;
  return { usage, ev: { ...kept.ev, calls: sum(first.ev.calls, again.ev.calls), turns: sum(first.ev.turns, again.ev.turns), usage } };
}

/** @param {unknown} a @param {unknown} b */
const sum = (a, b) => (typeof a === 'number' && typeof b === 'number' ? a + b : null);

/** #1544: the files read are those either try opened. @param {{ readable: number, unread?: string[] }} first @param {{ unread?: string[] }} again */
const readByBoth = (first, again) => {
  const unread = (first.unread ?? []).filter((f) => !Array.isArray(again.unread) || again.unread.includes(f));
  return { changedRead: first.readable - unread.length, unread };
};

const FOUND = /** @type {const} */ (['kept', 'dropped', 'stray', 'knownIssues']);
const sameFinding = (a, b) => (typeof a === 'string' ? a === b : a?.title === b?.title && a?.where === b?.where);

/** The re-run's result, the first run's findings it did not find again added after its own. @template {Record<string, any>} R @param {R} first @param {R} again @returns {R} */
const withFindingsOf = (first, again) => ({ ...again, ...Object.fromEntries(FOUND.map((k) => [k, [...(again[k] ?? []), ...(first[k] ?? []).filter((f) => !(again[k] ?? []).some((g) => sameFinding(f, g)))]])) });

/** @param {string} reviewer @param {{ gate: string, changedRead: number, changedFiles?: string[] }} r */
const readNothing = (reviewer, r) => reviewer === 'sonnet' && r.changedRead === 0 && READ_NOTHING.test(r.gate) && Boolean(r.changedFiles?.length);

/** @param {string} reviewer @param {{ gate: string, readable: number, changedRead: number, unread?: string[] }} r @param {import('./lib/read-gate.mjs').ReadGate | null} gate */
const thinFirst = (reviewer, r, gate) => (reviewer === 'sonnet' && gate && r.unread?.length && reviewHappened(r.gate, r) ? thinRead({ changedRead: r.changedRead, changedFiles: r.readable }, gate) : null);

/** @param {number | null | undefined} a @param {number | null | undefined} b */
const bothCosts = (a, b) => (typeof a === 'number' && typeof b === 'number' ? Math.round((a + b) * 1000) / 1000 : null);

/**
 * Each try of one review, in a home of its own and inside the start marker; review_start is journaled once for all of them (#1828).
 * @param {{ reviewer: string, model: string, effort: string, key: string | null, cwd: string, timeoutMs: number, event: (stage: string, detail?: unknown) => Promise<unknown>, mark?: (state: object) => void, run?: typeof runClaude }} o
 */
export function triesOf({ reviewer, model, effort, key, cwd, timeoutMs, event, mark = () => {}, run = runClaude }) {
  let started = null;
  return async (/** @type {string} */ prompt) => {
    mark({ pid: process.pid });
    let result;
    try {
      // Inside the try, so a home that cannot be made still ends the start marker.
      await inHome(reviewer, async (home) => {
        await (started ??= event('review_start', effort));
        result = await run(prompt, { reviewer, cwd, args: claudeArgs({ model, effort }), env: childEnv(reviewer, process.env, { key, home, model }), timeoutMs });
      });
    } finally {
      mark({ ended: new Date().toISOString() });
    }
    return result;
  };
}

/**
 * #1995: --car checked before anything runs; the reviewed car is its issue, else the car the PR's own head branch names on
 * GitHub, never the checkout's; null for any other, never a guess. @param {string | undefined} car @returns {(headRefName: unknown) => number | null}
 */
export function reviewedCar(car) {
  if (car !== undefined && !/^[1-9]\d{0,9}$/.test(car)) throw new Error(`--car is the car's issue number, not ${JSON.stringify(String(car).slice(0, 40))}`);
  const given = car === undefined ? null : Number(car);
  return (headRefName) => carIssueOf({ car: given, branch: headRefName });
}

/** Seconds, or a duration (90s, 10m, 1h): the review's deadline, never none (#1616). @param {unknown} text @returns {number} milliseconds */
export function timeoutOf(text) {
  const ms = durationOf(text) ?? 0;
  if (!(Number.isFinite(ms) && ms > 0)) throw new Error(`--timeout is seconds or a duration above 0 (900, 90s, 10m, 1h), not ${JSON.stringify(String(text).slice(0, 40))}`);
  return ms;
}

async function main() {
  const { values: a } = parseArgs({
    options: {
      pr: { type: 'string' },
      focus: { type: 'string' },
      out: { type: 'string' },
      reviewer: { type: 'string', default: 'sonnet' },
      model: { type: 'string' },
      effort: { type: 'string' },
      timeout: { type: 'string' },
      car: { type: 'string' },
      'allow-other-head': { type: 'boolean', default: false },
    },
  });
  if (!a.pr) throw new Error('--pr is required');
  const pr = Number(a.pr);
  const carOf = reviewedCar(a.car);
  const who = PATHS[a.reviewer];
  if (!who || !Object.hasOwn(PATHS, a.reviewer)) throw new Error(`--reviewer is sonnet, deepseek or kimi, not ${a.reviewer}`);
  const outside = Object.hasOwn(ENDPOINTS, a.reviewer);
  a.effort ??= defaultEffort(a.reviewer);
  if (!isEffort(a.effort)) throw new Error(`--effort is one of ${EFFORTS.join(', ')}, not ${JSON.stringify(String(a.effort).slice(0, 40))}`);
  if (a.model != null && !isModelName(a.model)) throw new Error(`--model is a model name as the CLI takes it, not ${JSON.stringify(String(a.model).slice(0, 40))}`);
  const timeoutMs = timeoutOf(a.timeout ?? TIMEOUTS[a.reviewer]);
  const deepseek = a.reviewer === 'deepseek';
  const access = outside ? null : accessOf();
  const model = a.model ?? who.model;
  const served = deepseek ? deepseekModel(model) : model;
  const claude = claudeToRun(process.env);
  try {
    execFileSync(claude, ['--version'], { stdio: 'ignore', timeout: 30_000 });
  } catch {
    throw new Error(`claude (Claude Code) at ${claude} does not run`);
  }
  let key = null;
  if (outside) {
    try {
      key = readKey({ provider: a.reviewer });
    } catch (error) {
      if (error instanceof LoginError) noteNoReview({ pr, out: a.out, gate: `FAIL (${error.message})`, effort: a.effort, name: who.key, fields: { kind: 'claude-review', reviewer: who.key, harness: HARNESS, model: served, ...(deepseek ? { alias: model } : {}) } });
      throw error;
    }
  }
  const clean = cleanerOf(a.reviewer, key);
  const rates = outside ? readRates(ratesFile(a.reviewer)) : null;
  const summary = await withPrCheckout({ pr, name: who.key, out: a.out, allowOtherHead: a['allow-other-head'] }, async ({ repo, view, base, out, checkout, allFiles }) => {
    const dir = path.join(out, `pr-${pr}`);
    fs.mkdirSync(dir, { recursive: true });
    const head = view.headRefOid;
    const started = Date.now();
    const startedAt = new Date(started).toISOString();
    const clock = readClock();
    const tag = startedAt;
    const journaled = REVIEWER_KEYS.includes(who.key);
    const event = (stage, detail = null) => (journaled ? record({ car_events: [reviewEvent({ stage, pr, car: carOf(view.headRefName), reviewer: who.key, head, tag, ts: new Date(), detail, source: 'claude-pr' })] }).then(() => refreshTrainStatus(pr)) : Promise.resolve());
    const marker = path.join(path.dirname(out), `${who.key}-${pr}.start.json`);
    const mark = (state) => outside && fs.writeFileSync(marker, JSON.stringify({ head, startedAt, timeoutSeconds: timeoutMs / 1000, ...state }));
    const timed = triesOf({ reviewer: a.reviewer, model, effort: a.effort, key, cwd: checkout, timeoutMs, event, mark });
    const keep = (name, text) => fs.writeFileSync(path.join(dir, name), text);
    const local = await reviewReading((focus) => reviewLocal({ cwd: checkout, repo, base, head, reviewer: a.reviewer, prLine: `PR #${pr}: ${view.title}`, focus, allFiles, clean, run: timed, keep }), { reviewer: a.reviewer, focus: await withLockedTest(a.focus, { branch: execFileSync('git', ['-C', repo, 'branch', '--show-current'], { encoding: 'utf8' }).trim(), title: view.title }), gate: a.reviewer === 'sonnet' ? readGate() : null });
    const { run, ev } = local;
    const reads = { changedRead: local.changedRead, readable: local.readable };
    const summary = {
      kind: 'claude-review',
      reviewer: who.key,
      harness: HARNESS,
      model: served,
      ...(deepseek ? { alias: model } : {}),
      ...(outside ? { endpoint: ENDPOINTS[a.reviewer] } : {}),
      effort: a.effort,
      methodologyVersion: local.methodologyVersion,
      pr,
      carIssue: carOf(view.headRefName),
      base,
      head,
      title: outside ? clean(view.title) : view.title,
      gate: local.gate,
      kept: local.kept,
      dropped: local.dropped,
      stray: local.stray,
      knownIssues: local.knownIssues,
      readable: local.readable,
      changedRead: local.changedRead,
      calls: ev.calls,
      turns: ev.turns,
      usage: ev.usage,
      ...(outside
        ? {
            ...priceOutside(a.reviewer, ev, { rates, at: startedAt, model }),
            usageByModel: ev.byModel,
            startedAt,
          }
        : {
            // At API prices, whichever access ran it; a re-run's first try included.
            costUsd: local.costUsd,
            ...(local.rerun ? { rerun: local.rerun } : {}),
          }),
      billing: access === API_KEY ? PLATFORM_KEY : who.billing,
      seconds: Math.round((Date.now() - started) / 1000),
      ...sleptDuring(clock),
      stderrTail: run.code !== 0 ? clean(run.stderr.split('\n').slice(-15).join('\n')).slice(-2000) : undefined,
      ...(run.capture ? { capture: run.capture } : {}),
      ...(failureOf(local.gate, reads) ? { attempts: { ...ev.attempts, exit: run.code } } : {}),
      ...ownProvenance({ withContext: true }),
      out: dir,
    };
    fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(summary, null, 2));
    keepPerHead(out, who.key, pr, summary);
    await event('review_landed', local.gate);
    return summary;
  });
  process.stderr.write(`PR #${pr}: ${summary.gate}, ${summary.kept.length} kept, ${summary.seconds}s${summary.hostSleptSeconds ? ` (the host slept for ${sleptText(summary.hostSleptSeconds * 1000)} of it)` : ''}${summary.costUsd != null && outside ? `, $${summary.costUsd}` : ''}${access ? `, on the ${accessName(access)}` : ''}\n`);
  process.stdout.write(JSON.stringify(summary) + '\n');
  await putReview(summary);
  const why = noReview(a.reviewer, summary);
  if (why) throw new Error(why);
}

/**
 * No round (the car report numbers them), and nothing of the prompt, the diff, the answer or the title.
 * @param {Record<string, any>} summary  the result.json this run wrote
 * @param {{ repo: string, now?: Date, version?: string | null }} o
 */
export function reviewResult(summary, { repo, now = new Date(), version }) {
  const stats = { ran: true, model: summary.model, effort: summary.effort, gate: summary.gate, kept: summary.kept?.length, dropped: summary.dropped?.length, changedRead: summary.changedRead, changedFiles: summary.readable, seconds: summary.seconds, costUsd: summary.costUsd, billing: summary.billing, harness: summary.harness, tokens: summary.usage, methodologyVersion: summary.methodologyVersion };
  const [row] = reviewRunRows({ pr: summary.pr, rounds: [{ head: summary.head, [summary.reviewer]: stats }], recordedAt: now.toISOString(), source: 'claude-pr' });
  delete row.round;
  return envelope({ kind: 'car-review', repo, subject: { reviewer: summary.reviewer, pr: summary.pr, head: summary.head }, rows: { review_runs: withCarIssue('review_runs', [row], summary.carIssue) }, producer: 'claude-pr.mjs', now, provenance: carriedBy(summary) ?? {}, ...(version === undefined ? {} : { version }) });
}

// Shadow mode: the journal's writers are as before. Never throws; off where record() is unless RT_INBOX names one.
/** @param {Record<string, any>} summary @param {{ env?: NodeJS.ProcessEnv, repo?: string, now?: Date }} [o] */
export async function putReview(summary, { env = process.env, repo, now } = {}) {
  if (qualityOff(env) && !env.RT_INBOX) return { ok: false, skipped: true };
  let file;
  try {
    file = reviewResult(summary, { repo: repo ?? repoOf(env), now });
  } catch (error) {
    process.stderr.write(`== inbox: not put (${String(error?.message ?? error).slice(0, 300)}); nothing else is affected\n`);
    return { ok: false, error: String(error?.message ?? error) };
  }
  return putResult(file, { env });
}

// An outside reviewer's no-review is said and never run again: the route is supported by nobody.
export function noReview(reviewer, summary) {
  if (!Object.hasOwn(ENDPOINTS, reviewer) || reviewHappened(summary?.gate, summary)) return null;
  return `${reviewer === 'kimi' ? 'Kimi' : 'DeepSeek'}'s agentic review did not review: ${summary?.gate ?? 'no gate'}. Said in the car report, and not run again (#891)`;
}

if (isMain(import.meta.url)) runMain('claude-pr', main);
