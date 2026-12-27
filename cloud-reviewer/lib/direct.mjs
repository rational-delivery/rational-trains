// A Gemini review as ONE Vertex request, the changed files handed in whole, no tools, no CLI: it never gates.
// It keeps the agentic path's prompt, quote gate, generationConfig and prices, or the comparison is worthless.
// Never sent: a PR over MAX_PROMPT_TOKENS (a FAIL naming the files), never a third of a PR read as all of it.
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { buildDiff, renamesOf } from './diff.mjs';
import { buildPrompt, reviewedSystemFolder, reviewFacts } from './prompt.mjs';
import { checkReport, NO_FINDINGS } from './check-quotes.mjs';
import { costOf } from './gemini-rates.mjs';
import { sideNotesOf } from './ladder.mjs';
import { scrub } from '../codex-train.mjs';
import { changedNames, collectFiles, retryWait } from './deepseek.mjs';
import { estimateTokens } from '../../lib/tokens.mjs';
import { reviewerWhole } from './reviewer-settings.mjs';
import { gcloudToken } from '../../lib/gcloud.mjs';
import { methodologyVersion } from '../../lib/methodology.mjs';

export const HARNESS = 'toolless';
// Estimated high (bytes / 3).
export const MAX_PROMPT_TOKENS = reviewerWhole('RT_TOOLLESS_MAX_PROMPT_TOKENS');
export const TIMEOUT_SECONDS = reviewerWhole('RT_GEMINI_TIMEOUT_SECONDS');
const MIN_RETRY_MS = 60_000;
// A network failure after this long may have reached the model and been billed: it is not sent again.
export const FAST_FAILURE_MS = 30_000;
// As the pinned Gemini CLI sends it for 3.1 Pro and Argon (recorded by thinking-probe.mjs); a test holds it.
export const GENERATION_CONFIG = Object.freeze({
  temperature: 1,
  topP: 0.95,
  topK: 64,
  thinkingConfig: Object.freeze({ includeThoughts: true, thinkingLevel: 'HIGH' }),
});

export const requestBody = (prompt) => ({
  contents: [{ role: 'user', parts: [{ text: String(prompt) }] }],
  generationConfig: structuredClone(GENERATION_CONFIG),
});

const MODEL_NAME = /^[a-z0-9][a-z0-9.-]{0,79}$/;
const PROJECT_NAME = /^[a-z][a-z0-9-]{4,61}$/;

export function vertexUrl({ project, location = 'global', model }) {
  if (!MODEL_NAME.test(String(model ?? ''))) throw new Error(`not a model name: ${String(model).slice(0, 80)}`);
  if (!PROJECT_NAME.test(String(project ?? ''))) throw new Error(`not a project id: ${String(project).slice(0, 80)}`);
  if (!/^[a-z0-9-]{1,40}$/.test(String(location))) throw new Error(`not a location: ${String(location).slice(0, 80)}`);
  const host = location === 'global' ? 'aiplatform.googleapis.com' : `${location}-aiplatform.googleapis.com`;
  return `https://${host}/v1/projects/${project}/locations/${location}/publishers/google/models/${model}:generateContent`;
}

export function tokensOf(u) {
  if (!u || typeof u !== 'object') return null;
  const prompt = Number(u.promptTokenCount) || 0;
  const cached = Number(u.cachedContentTokenCount) || 0;
  const total = Number(u.totalTokenCount) || 0;
  return { input: Math.max(0, prompt - cached), cached, output: Math.max(0, total - prompt), total, largestPrompt: prompt };
}

function addTokens(a, b) {
  if (!a) return b ?? null;
  if (!b) return a;
  return { input: a.input + b.input, cached: a.cached + b.cached, output: a.output + b.output, total: a.total + b.total, largestPrompt: Math.max(a.largestPrompt, b.largestPrompt) };
}

function answerOf(json) {
  const candidate = json?.candidates?.[0] ?? null;
  const parts = candidate?.content?.parts ?? [];
  return {
    answer: parts.filter((p) => typeof p?.text === 'string' && !p.thought).map((p) => p.text).join('').trim(),
    finish: candidate?.finishReason ?? null,
    blocked: json?.promptFeedback?.blockReason ?? null,
  };
}

const RETRYABLE = [429, 500, 502, 503, 504];

async function errorText(res) {
  let text = '';
  try {
    text = (await res.text()).slice(0, 4000);
  } catch {
    return '';
  }
  try {
    const e = JSON.parse(text);
    text = (Array.isArray(e) ? e[0] : e)?.error?.message ?? text;
  } catch {
  }
  return scrub(String(text).replace(/\s+/g, ' ').trim()).slice(0, 300);
}

// Not fetch: undici gives up on headers after 300 s, and generateContent sends them only once the answer is written.
/** @param {string | URL} url @param {{ method?: string, headers?: Record<string, string>, body?: unknown, signal?: AbortSignal }} [options] */
export function nodeFetch(url, { method = 'GET', headers = {}, body = null, signal } = {}) {
  return new Promise((resolve, reject) => {
    const client = String(url).startsWith('http:') ? http : https;
    const sent = body == null ? null : Buffer.from(String(body), 'utf8');
    const req = client.request(url, { method, headers: { ...headers, ...(sent ? { 'Content-Length': sent.length } : {}) }, signal }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('error', reject);
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, headers: { get: (name) => res.headers[String(name).toLowerCase()] ?? null }, text: async () => text });
      });
    });
    req.on('error', reject);
    if (sent) req.write(sent);
    req.end();
  });
}

// A timeout is never tried again: it would double the bill for the same outcome. Never throws: see `error`.
// `fetchImpl` has no default on purpose: the caller says where the request goes.
export async function callVertex({ url, token, body, fetchImpl, timeoutMs = TIMEOUT_SECONDS * 1000, retries = 1, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => Date.now() }) {
  if (typeof fetchImpl !== 'function') throw new Error('callVertex needs fetchImpl: where the request goes is the caller\'s to say');
  const out = { answer: '', finish: null, blocked: null, tokens: null, status: null, attempts: 0, error: null, json: null };
  const budget = timeoutMs >= 60_000 ? `${Math.round(timeoutMs / 60_000)} min` : `${Math.round(timeoutMs / 1000)} s`;
  const deadline = now() + timeoutMs;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    for (;;) {
      out.attempts++;
      const again = (wait = 0) => out.attempts <= retries && now() + wait + MIN_RETRY_MS <= deadline;
      const sentAt = now();
      let res;
      try {
        res = await fetchImpl(url, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: controller.signal });
      } catch (error) {
        if (controller.signal.aborted) {
          out.error = `timed out after ${budget}`;
          break;
        }
        if (now() - sentAt < FAST_FAILURE_MS && again()) continue;
        const cause = error?.cause?.code ?? error?.code ?? null;
        out.error = `could not reach Vertex: ${scrub(String(error?.message ?? error)).slice(0, 200)}${cause ? ` (${scrub(String(cause)).slice(0, 60)})` : ''}${out.attempts > 1 ? `, after ${out.attempts} attempts` : ''}`;
        break;
      }
      out.status = res.status;
      if (!res.ok) {
        const text = await errorText(res);
        const wait = retryWait(res.headers?.get?.('retry-after') ?? null, out.attempts);
        if (RETRYABLE.includes(res.status) && again(wait)) {
          await sleep(wait);
          continue;
        }
        out.error = `HTTP ${res.status}${text ? `: ${text}` : ''}${out.attempts > 1 ? `, after ${out.attempts} attempts` : ''}`;
        break;
      }
      let json;
      try {
        json = JSON.parse(await res.text());
      } catch {
        out.error = controller.signal.aborted ? `timed out after ${budget}` : 'the response is not JSON';
        break;
      }
      out.json = json;
      out.tokens = addTokens(out.tokens, tokensOf(json.usageMetadata));
      const got = answerOf(json);
      out.answer = got.answer;
      out.finish = got.finish;
      out.blocked = got.blocked;
      if (!out.answer && !out.blocked && (out.finish == null || out.finish === 'STOP') && again()) continue;
      break;
    }
  } finally {
    clearTimeout(timer);
  }
  return out;
}

// The token is never written anywhere: it goes into one Authorization header.
export async function accessToken({ env = process.env, fetchImpl = fetch, exec = execFileSync } = {}) {
  if (env.CLOUD_RUN_JOB || env.K_SERVICE) {
    const res = await fetchImpl('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token', { headers: { 'Metadata-Flavor': 'Google' }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`the metadata server gave no token (HTTP ${res.status})`);
    const token = (await res.json())?.access_token;
    if (typeof token !== 'string' || !token) throw new Error('the metadata server gave no token');
    return token;
  }
  let token;
  try {
    token = gcloudToken({ env, exec, timeoutMs: 60_000 });
  } catch (error) {
    throw new Error(`no Vertex token: ${error.message}`);
  }
  if (!/^\S{20,}$/.test(token)) throw new Error('no Vertex token: `gcloud auth print-access-token` gave none of a token\'s shape');
  return token;
}

function overCap({ tokens, maxPromptTokens = MAX_PROMPT_TOKENS, files = [] }) {
  if (tokens <= maxPromptTokens) return null;
  const sized = [...files].sort((a, b) => b.text.length - a.text.length || (a.path < b.path ? -1 : 1));
  const named = sized.slice(0, 5).map((f) => `${f.path} ~${estimateTokens(f.text).toLocaleString('en')}`);
  const more = sized.length - named.length;
  return {
    gate: `FAIL (the prompt is about ${tokens.toLocaleString('en')} tokens, over the ${maxPromptTokens.toLocaleString('en')}-token cap: nothing was sent, so none of the ${files.length} changed file${files.length === 1 ? '' : 's'} was reviewed. Left out: ${named.join(', ') || 'the diff alone is over the cap'}${more > 0 ? `, and ${more} more` : ''}. The agentic harness reads what it needs: the gemini-reviewer job)`,
    leftOut: sized.map((f) => f.path),
  };
}

// getToken and fetchImpl are required, so no test reaches Vertex by forgetting one; no default project either.
export async function reviewToolless({ repo, base, head, paths = null, prLine, focus = null, model, project, location = 'global', out, getToken, fetchImpl, timeoutMs = TIMEOUT_SECONDS * 1000, maxPromptTokens = MAX_PROMPT_TOKENS, retries = 1, sleep, now = () => Date.now() }) {
  if (typeof getToken !== 'function' || typeof fetchImpl !== 'function') throw new Error('reviewToolless needs getToken and fetchImpl');
  if (!project) throw new Error('reviewToolless needs the project: GOOGLE_CLOUD_PROJECT in the job, rational-trains/lib/config.mjs locally');
  const started = now();
  fs.mkdirSync(out, { recursive: true });
  for (const f of ['prompt.txt', 'answer.md', 'response.json']) fs.rmSync(path.join(out, f), { force: true });
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const tracked = git('ls-tree', '-r', '-z', '--name-only', '--end-of-options', head).split('\0').filter(Boolean);
  const { diff, included, omitted, skipped, binary } = buildDiff(repo, base, head, paths);
  const { files, notSent } = collectFiles({ root: repo, changed: paths ?? changedNames(repo, base, head), tracked });
  const method = methodologyVersion();
  const prompt = scrub(buildPrompt({ prLine, focus, diff, omitted, skipped, binary, files, notGiven: notSent, facts: reviewFacts(repo, base), rt: reviewedSystemFolder(repo) }));
  fs.writeFileSync(path.join(out, 'prompt.txt'), prompt);
  const promptTokensEstimate = estimateTokens(prompt);
  // A file it could never be handed (deleted, a symlink, binary) is reviewed from the diff, not one it failed to read.
  const atHead = new Set(tracked);
  const never = new Set(notSent.map((n) => n.path));
  const readable = included.filter((f) => atHead.has(f) && !never.has(f));
  const common = {
    kind: 'gemini-review',
    harness: HARNESS,
    model,
    geminiVersion: null,
    methodologyVersion: method,
    checkout: git('rev-parse', 'HEAD').trim(),
    base,
    head,
    prLine,
    toolCalls: {},
    refusedTools: [],
    diffFiles: included.length,
    omittedFiles: omitted.length,
    binaryFiles: binary.length,
    skippedFiles: skipped.length,
    promptTokensEstimate,
    maxPromptTokens,
  };
  const seconds = () => Math.round((now() - started) / 1000);
  // A review that did not happen opened nothing, whatever was put in the prompt.
  const noReview = (gate, extra = {}) => ({ ...common, gate, fileReads: 0, attempts: 0, changedRead: 0, unreadChanged: readable, kept: [], dropped: [], stray: [], noFindings: false, sideNotes: '', handed: { sent: [], notSent }, ...extra, seconds: seconds() });

  const over = overCap({ tokens: promptTokensEstimate, maxPromptTokens, files });
  if (over) return noReview(over.gate, { leftOut: over.leftOut });

  let url;
  let token;
  try {
    url = vertexUrl({ project, location, model });
    token = await getToken();
  } catch (error) {
    return noReview(`FAIL (${scrub(String(error?.message ?? error)).slice(0, 200)})`);
  }
  const run = await callVertex({ url, token, body: requestBody(prompt), fetchImpl, timeoutMs, retries, ...(sleep ? { sleep } : {}), now });
  if (run.json) fs.writeFileSync(path.join(out, 'response.json'), JSON.stringify(run.json, null, 2));
  const answer = run.answer;
  fs.writeFileSync(path.join(out, 'answer.md'), answer);
  const cost = run.tokens ? costOf(run.tokens, model, now()) : null;
  const priced = cost?.costUsd == null ? {} : { costUsd: cost.costUsd, ...(cost.tier && cost.tier !== 'flat' ? { priceTier: cost.tier } : {}), ...(cost.discount ? { costEffectiveUsd: cost.costEffectiveUsd, discount: cost.discount } : {}) };
  // A request went out: with no usage reported its cost is unknown, never 0.
  const facts = { attempts: run.attempts, requestSent: run.attempts > 0, finishReason: run.finish, httpStatus: run.status, tokens: run.tokens, ...priced };

  if (run.error || !answer) {
    const why = run.error ?? [run.blocked ? `blocked: ${run.blocked}` : null, run.finish && run.finish !== 'STOP' ? `no answer (finish ${run.finish})` : 'empty answer'].filter(Boolean).join(', ');
    return noReview(`FAIL (${why}${run.attempts > 1 && !/after \d+ attempts/.test(why) ? `, after ${run.attempts} attempts` : ''})`, { ...facts, stderrTail: run.error ?? undefined });
  }
  const sent = files.map((f) => f.path);
  const read = readable.filter((f) => sent.includes(f));
  const baseFiles = git('ls-tree', '-r', '-z', '--name-only', '--end-of-options', base).split('\0').filter(Boolean);
  const readBase = (file) => {
    try {
      return execFileSync('git', ['show', `${base}:${file}`], { cwd: repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return null;
    }
  };
  const result = checkReport(answer, { root: repo, fileReads: sent.length + (diff.trim() ? 1 : 0), allFiles: tracked, baseFiles, readBase, renames: renamesOf(repo, base, head) });
  if (readable.length && !read.length && !result.gate.startsWith('FAIL')) result.gate = `FAIL (read none of the ${readable.length} changed file${readable.length > 1 ? 's' : ''})`;
  // A cut-off answer may have lost a finding: never a pass.
  if (run.finish !== 'STOP' && /^PASS/.test(result.gate)) result.gate = `FAIL (cut off: finish ${run.finish ?? 'missing'}, the answer may be incomplete)`;
  return {
    ...common,
    ...facts,
    gate: result.gate,
    fileReads: sent.length,
    changedRead: read.length,
    unreadChanged: readable.filter((f) => !read.includes(f)),
    kept: result.kept,
    dropped: result.dropped,
    stray: result.stray ?? [],
    noFindings: result.gate === 'PASS (no findings)' && NO_FINDINGS.test(answer),
    sideNotes: sideNotesOf(answer),
    handed: { sent, notSent },
    seconds: seconds(),
  };
}
