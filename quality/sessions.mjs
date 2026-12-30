// One API request is logged as several lines, its output growing as it streams: counted once, by request id, across every file.
// Transcripts never leave the machine; only per-car totals go to the journal.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

import { cacheDir, deploymentOf } from '../lib/files.mjs';
import { ConfigError, DEPLOYMENT_NAME, isDeployment, loadSettings } from '../lib/settings.mjs';
import { accountsOf, defaultAccount, inHome } from '../train/usage.mjs';
import { CATALOG as RATES, priceOf } from './rates/index.mjs';

export { RATES };

/** cars.source of a merged car's row whose developer columns were read again from its transcript: the views (cars_latest) take them after the merge (#2863). */
export const TRANSCRIPT_REPAIR = 'transcript-repair';

const identityOf = (file) => {
  try {
    const { dev, ino } = fs.statSync(file, { bigint: true });
    return `${dev}:${ino}`;
  } catch {
    return file;
  }
};

const isLink = (file) => fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() === true;

/** Each file or folder once, by its inode: its own path before a link's, since what belongs to a transcript lies beside it. @param {string[]} files */
export function onceEach(files) {
  const links = files.filter(isLink);
  const seen = new Set();
  return [...files.filter((file) => !links.includes(file)), ...links].filter((file) => {
    const id = identityOf(file);
    return !seen.has(id) && seen.add(id);
  });
}

/** A folder's entries, none where it is not there; one that is there and cannot be read throws: a part is never read as the whole. @param {string} dir */
export function entriesOf(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes(/** @type {any} */ (error).code)) return [];
    throw error;
  }
}

/** The transcripts of every account here (#2863): ~/.claude's, each RT_CLAUDE_ACCOUNTS folder's, CLAUDE_CONFIG_DIR's. Throws where the accounts cannot be read. @param {NodeJS.ProcessEnv} [env] @returns {string | string[]} */
export function transcriptRoots(env = process.env) {
  const own = env.CLAUDE_CONFIG_DIR?.trim();
  let listed;
  try {
    listed = accountsOf(env);
  } catch (error) {
    // The loader's words name the variable last, past where a line is cut.
    throw new Error(`RT_CLAUDE_ACCOUNTS could not be read: ${String(/** @type {any} */ (error)?.message ?? error)}`, { cause: error });
  }
  const dirs = [defaultAccount(env).dir, ...listed.map((a) => a.dir), ...(own ? [inHome(own, env)] : [])];
  return onceEach(dirs.map((dir) => path.join(dir, 'projects')));
}

/** @param {string | string[]} root one projects folder or several */
const projectFolders = (root) => [root].flat().flatMap((r) => namesIn(r, isDir).map((name) => ({ name, dir: path.join(r, name) })));

/** The first deployment's name where one is needed (the inbox's, the views'), so its prefix with none declared. */
const UNNAMED_PREFIX = 'first-wt-';

/** RT_WORKTREE_PREFIX, the product's own prefix whatever its deployment is named (#1973). @param {NodeJS.ProcessEnv} [env] @returns {string | null} */
export const declaredPrefix = (env = process.env) => loadSettings({ env }).get('worktreePrefix') ?? null;

/**
 * A name that is no deployment's is refused, never read as the first deployment: it would count the first deployment's sessions as its own.
 * @param {string | null} [deployment]  the setting's by default (deploymentOf), null the first deployment's
 * @param {string | null} [declared]  RT_WORKTREE_PREFIX, which wins
 */
export const worktreePrefix = (deployment = deploymentOf(), declared = declaredPrefix()) => {
  if (declared) return declared;
  if (deployment == null) return UNNAMED_PREFIX;
  if (!isDeployment(deployment)) throw new ConfigError(`a deployment is a short name (rational-delivery), never a reserved one, not ${JSON.stringify(String(deployment).slice(0, 80))}`, 'RT_DEPLOYMENT');
  return `${deployment}-wt-`;
};

export const cacheFileOf = (deployment = null) => path.join(cacheDir('quality', { deployment }), 'session-usage.json');

const CAR_SEGMENT = /^(.+-wt-)(\d+)[a-z]?$/;

const carDirs = (p) =>
  String(p ?? '')
    .split('/')
    .slice(1)
    .map((segment) => segment.match(CAR_SEGMENT))
    .filter(Boolean)
    .map((m) => /** @type {[string, number]} */ ([m[1], Number(m[2])]));

export const issueOf = (cwd, prefix = worktreePrefix()) => carDirs(cwd).find(([own]) => own === prefix)?.[1] ?? null;

// Another product's car worktree: a `<name>-wt-<issue>` segment whose prefix is not `prefix`, a reserved or historical name included.
export const isForeign = (p, prefix = worktreePrefix()) => carDirs(p).some(([own]) => own !== prefix && DEPLOYMENT_NAME.test(own.slice(0, -'-wt-'.length)));

export const agentOf = (file) => String(file ?? '').match(/\/subagents\/agent-([^/]+)\.jsonl$/)?.[1] ?? null;

export const isIsolated = (cwd) => /\/\.claude\/worktrees\/agent-[^/]+(?:\/|$)/.test(String(cwd ?? ''));

const unquote = (s) => String(s ?? '').replace(/^["']|["']$/g, '');

// Quoted text and heredoc bodies masked to `_` (line breaks kept), so every index still points at the same place in the command.
export function executable(command) {
  const s = String(command ?? '');
  let out = '';
  let i = 0;
  const heredocs = [];
  while (i < s.length) {
    const [text, next] = maskedAt(s, i, heredocs);
    out += text;
    i = next;
  }
  return out;
}

const lineEnd = (s, i) => {
  const nl = s.indexOf('\n', i);
  return nl < 0 ? s.length : nl;
};

const HEREDOC = /^<<(-?)[ \t]*(['"]?)([A-Za-z_][\w.-]*)\2/;

function maskedAt(s, i, heredocs) {
  const c = s[i];
  if (c === '\\') return [s.slice(i, i + 2), i + 2];
  if (c === '#' && (i === 0 || /[\s;&|()]/.test(s[i - 1]))) {
    const end = lineEnd(s, i);
    return ['_'.repeat(end - i), end];
  }
  if (c === "'" || c === '"') return maskedQuote(s, i);
  if (s.startsWith('<<<', i)) return ['<<<', i + 3];
  const h = c === '<' ? s.slice(i).match(HEREDOC) : null;
  if (h) {
    heredocs.push({ word: h[3], tabs: h[1] === '-' });
    return [h[0], i + h[0].length];
  }
  if (c !== '\n') return [c, i + 1];
  const [body, next] = maskedHeredocs(s, i + 1, heredocs.splice(0));
  return [c + body, next];
}

function maskedQuote(s, i) {
  const c = s[i];
  let j = i + 1;
  while (j < s.length && s[j] !== c) j += c === '"' && s[j] === '\\' ? 2 : 1;
  if (j < s.length) return [`${c}${'_'.repeat(j - i - 1)}${c}`, j + 1];
  // Never closed (a stray apostrophe): masked to the end of its line only.
  const end = lineEnd(s, i);
  return [`${c}${'_'.repeat(end - i - 1)}`, end];
}

function maskedHeredocs(s, from, heredocs) {
  let out = '';
  let i = from;
  for (const heredoc of heredocs) {
    const [body, next] = maskedBody(s, i, heredoc);
    out += body;
    i = next;
  }
  return [out, i];
}

function maskedBody(s, from, { word, tabs }) {
  let out = '';
  let i = from;
  while (i < s.length) {
    const nl = s.indexOf('\n', i);
    const end = nl < 0 ? s.length : nl;
    const line = s.slice(i, end);
    const last = (tabs ? line.replace(/^\t+/, '') : line) === word;
    out += `${last ? line : line.replace(/./g, '_')}${nl < 0 ? '' : '\n'}`;
    i = end + 1;
    if (last) break;
  }
  return [out, i];
}

// Shell words that may lead a simple command (`then`, `!`), then variable assignments (`X=1 git …`).
const LEAD = String.raw`^\s*(?:(?:then|do|else|time|!|\{)\s+)*(?:[A-Za-z_]\w*=\S*\s+)*`;
const CD = new RegExp(`${LEAD}cd\\s+(?:--\\s+)?("[^"]*"|'[^']*'|[^\\s;&|)]+)`, 'd');
const GIT_C = new RegExp(`${LEAD}git\\s+-C\\s+("[^"]*"|'[^']*'|[^\\s;&|]+)`, 'd');
const WORKTREE_ADD = new RegExp(`${LEAD}git\\s+worktree\\s+add\\b`);

// Only where a call works, never what it says: a path in a `printf '…'`, an `echo` or a heredoc is no work there.
export function worksIn(name, input, prefix = worktreePrefix()) {
  return [...new Set(pathsIn(name, input).map((p) => issueOf(p, prefix)).filter(Boolean))];
}

export const worksElsewhere = (name, input, prefix = worktreePrefix()) => pathsIn(name, input).some((p) => isForeign(p, prefix));

function pathsIn(name, input) {
  if (name === 'Bash') return bashPaths(String(input?.command ?? '')).map(unquote);
  return ['file_path', 'path', 'notebook_path'].filter((k) => typeof input?.[k] === 'string').map((k) => unquote(input[k]));
}

function bashPaths(cmd) {
  const out = [];
  const run = executable(cmd);
  let from = 0;
  for (const sep of [...run.matchAll(/[;&|()\n]/g), { index: run.length }]) {
    const masked = run.slice(from, sep.index);
    const said = cmd.slice(from, sep.index);
    from = sep.index + 1;
    for (const re of [CD, GIT_C]) {
      const m = masked.match(re);
      if (m) out.push(said.slice(...m.indices[1]));
    }
    const added = WORKTREE_ADD.test(masked) ? worktreeAddPath(masked, said) : null;
    if (added != null) out.push(added);
  }
  return out;
}

/** The first argument that is no option nor an option's value. */
function worktreeAddPath(masked, said) {
  const args = [...masked.matchAll(/("[^"]*"|'[^']*'|[^\s"']+)/dg)].map((t) => said.slice(...t.indices[1]));
  const rest = args.slice(args.indexOf('add', args.indexOf('worktree')) + 1);
  for (let k = 0; k < rest.length; k += 1) {
    if (['-b', '-B', '--reason'].includes(rest[k])) k += 1;
    else if (!rest[k].startsWith('-')) return rest[k];
  }
  return null;
}

export const describedCar = (description) => {
  const n = Number(String(description ?? '').match(/\bcar (?:\d+ )?#(\d+)\b/i)?.[1]);
  return n > 0 ? n : null;
};

// Unmapped is `{ issue: null, candidates }`: each candidate's session is then unknown, never partial.
export function laneCar({ description = null, works = [], foreign = false } = {}) {
  const named = describedCar(description);
  const own = [...new Set((works ?? []).map(Number).filter((n) => n > 0))];
  if (!own.length && foreign) return { issue: null, candidates: [] };
  if (named) return !own.length || own.includes(named) ? { issue: named, candidates: [named] } : { issue: null, candidates: [named, ...own] };
  if (own.length === 1) return { issue: own[0], candidates: own };
  return { issue: null, candidates: own };
}

export function descriptionOf(file) {
  try {
    return JSON.parse(fs.readFileSync(String(file).replace(/\.jsonl$/, '.meta.json'), 'utf8'))?.description ?? null;
  } catch {
    return null;
  }
}

/** One request's tokens as its usage says them: a cache write whose lifetime is not said is a 5-minute one. */
export function tokensOf(usage) {
  const u = usage ?? {};
  const w5m = u.cache_creation ? Number(u.cache_creation.ephemeral_5m_input_tokens ?? 0) : Number(u.cache_creation_input_tokens ?? 0);
  return { input: Number(u.input_tokens ?? 0), cache_write_5m: w5m, cache_write_1h: Number(u.cache_creation?.ephemeral_1h_input_tokens ?? 0), cache_read: Number(u.cache_read_input_tokens ?? 0), output: Number(u.output_tokens ?? 0) };
}

/** One request at the catalog's price: null for an unknown model, never 0 and never another model's. */
export function price(usage, model, speed, rates = RATES) {
  const tokens = tokensOf(usage);
  const { input, cache_write_5m, cache_write_1h, cache_read, output } = tokens;
  return { tokens, costUsd: priceOf([{ input, cache_read, cache_write: { '5m': cache_write_5m, '1h': cache_write_1h }, output }], model, null, { speed, catalog: rates }).usd };
}

const requestOf = (j) => j?.requestId ?? j?.message?.id;

function entryFrom(j, { anyCwd = false, prefix = null } = {}) {
  const issue = issueOf(j?.cwd, prefix);
  const usage = j?.message?.usage;
  const id = requestOf(j);
  if (j?.type !== 'assistant' || (!issue && !anyCwd) || !usage || !id) return null;
  const tokens = tokensOf(usage);
  const t = [tokens.input, tokens.cache_write_5m, tokens.cache_write_1h, tokens.cache_read, tokens.output];
  if (t.every((v) => v === 0)) return null;
  return { r: id, i: issue, m: j.message?.model ?? null, s: usage.speed ?? null, t, d: j.timestamp ?? null };
}

/** Any assistant line's usage as an entry, wherever it ran; null for none or all zero. */
export const usageEntry = (j) => entryFrom(j, { anyCwd: true });

/**
 * One request's lines reduced to one (#802, #1265): the usage with the greatest output stays, the first line's
 * attribution with it. Null when the line changed nothing; else `was`, the usage it replaced (null for a new request).
 * @param {Map<string, { e: { t: number[] } }>} requests
 */
export function keepGreatest(requests, id, e, attribution = {}) {
  const had = requests.get(id);
  if (!had) {
    requests.set(id, { ...attribution, e });
    return { was: null, kept: requests.get(id) };
  }
  if (!(e.t[4] > had.e.t[4])) return null;
  const was = had.e;
  had.e = e;
  return { was, kept: had };
}

/** An entry's price at the rates now; null for an unknown model. */
export function entryPrice(e, rates = RATES) {
  const [input, w5, w1, read, output] = e.t;
  return price({ input_tokens: input, cache_read_input_tokens: read, output_tokens: output, cache_creation: { ephemeral_5m_input_tokens: w5, ephemeral_1h_input_tokens: w1 } }, e.m, e.s, rates).costUsd;
}

// Entries keep tokens, not a price: prices apply when summed, so a rates change reaches every cached entry.
export function entryOf(line, prefix = worktreePrefix()) {
  if (!line.includes('"usage"') || !line.includes(prefix)) return null;
  let j;
  try {
    j = JSON.parse(line);
  } catch {
    return null;
  }
  return entryFrom(j, { prefix });
}

// Adds where the line's tool calls work to `works`; true when any works in another deployment's.
function toolWork(j, prefix, works) {
  let elsewhere = false;
  for (const b of Array.isArray(j.message?.content) ? j.message.content : []) {
    if (b?.type !== 'tool_use') continue;
    for (const n of worksIn(b.name, b.input, prefix)) works.add(n);
    if (worksElsewhere(b.name, b.input, prefix)) elsewhere = true;
  }
  return elsewhere || isForeign(j.cwd, prefix);
}

/** @param {string} line */
const assistantOf = (line) => {
  if (!line.includes('"assistant"')) return null;
  try {
    const j = JSON.parse(line);
    return j?.type === 'assistant' ? j : null;
  } catch {
    return null;
  }
};

// `foreign` appears only when true, so a lane that never worked elsewhere reads as before.
export function readAgentLines(lines, prefix = worktreePrefix()) {
  const entries = [];
  const works = new Set();
  let isolated = false;
  let foreign = false;
  for (const line of lines) {
    const j = assistantOf(line);
    if (!j) continue;
    if (isIsolated(j.cwd)) isolated = true;
    if (toolWork(j, prefix, works)) foreign = true;
    const e = entryFrom(j, { anyCwd: true, prefix });
    if (e) entries.push(e);
  }
  // A subagent in its parent's directory keeps only its lines in a car's worktree, as the session's own do.
  return { entries: isolated ? entries : entries.filter((e) => e.i), agent: { isolated, works: [...works], ...(foreign ? { foreign } : {}) } };
}

async function* linesOf(file) {
  const rl = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of rl) yield line;
}

async function readFile(file, prefix) {
  if (agentOf(file)) {
    const lines = [];
    for await (const line of linesOf(file)) lines.push(line);
    return readAgentLines(lines, prefix);
  }
  const entries = [];
  for await (const line of linesOf(file)) {
    const e = entryOf(line, prefix);
    if (e) entries.push(e);
  }
  return { entries };
}

function listJsonl(dir) {
  const out = [];
  for (const d of entriesOf(dir)) {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) out.push(...listJsonl(p));
    else if (d.name.endsWith('.jsonl')) out.push(p);
  }
  return out;
}

// A car's session with an unknown part (`unpriced` or `unmapped`) is unknown.
export async function sessionUsage({ deployment = deploymentOf(), prefix = worktreePrefix(deployment), root = transcriptRoots(), cacheFile = cacheFileOf(deployment), rates = RATES, describe = descriptionOf } = {}) {
  const next = await readAll(root, readCache(cacheFile), prefix);
  writeCache(cacheFile, next);
  const byIssue = new Map();
  const of = (issue) => {
    if (!byIssue.has(issue)) byIssue.set(issue, { issue, requests: 0, tokens: [0, 0, 0, 0, 0], costUsd: 0, unpriced: 0, agents: 0, agentCostUsd: 0, unmapped: 0, first: null, last: null });
    return byIssue.get(issue);
  };
  // A request keeps the car of its first line and the usage of its final one (#802): a streamed reply grows its output line by line.
  const requests = new Map();
  for (const [file, { entries, agent }] of Object.entries(next)) {
    const lane = laneOfFile(file, agent, entries, describe);
    if (lane && !lane.issue) for (const c of lane.candidates) of(c).unmapped += 1;
    for (const e of entries ?? []) keepRequest(requests, e, lane, file);
  }
  const lanes = new Set();
  for (const request of requests.values()) addRequest(of(request.issue), request, rates, lanes);
  return byIssue;
}

function readCache(cacheFile) {
  try {
    return JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
  } catch {
    // No cache yet: every file is read.
    return {};
  }
}

async function readAll(root, cache, prefix) {
  const next = {};
  for (const file of onceEach([root].flat().flatMap(listJsonl))) {
    const st = fs.statSync(file);
// Bump the version when an entry's shape changes; the prefix is in the key so another prefix's entry is never served.
    const key = `${agentOf(file) ? 'v4' : 'v2'}:${st.size}:${Math.floor(st.mtimeMs)}:${prefix}`;
    next[file] = cache[file]?.key === key ? cache[file] : { key, ...(await readFile(file, prefix)) };
  }
  return next;
}

function writeCache(cacheFile, next) {
  try {
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    fs.writeFileSync(cacheFile, JSON.stringify(next));
  } catch {
    // A cache that cannot be written only costs the next run a re-read.
  }
}

// A lane is mapped as a whole, a line in a car's worktree included; a subagent in its parent's directory goes line by line.
function laneOfFile(file, agent, entries, describe) {
  if (!agent?.isolated) return null;
  return laneCar({ description: describe(file), works: [...(agent.works ?? []), ...(entries ?? []).filter((e) => e.i).map((e) => e.i)], foreign: agent.foreign === true });
}

function keepRequest(requests, e, lane, file) {
  const issue = lane ? lane.issue : e.i ?? null;
  if (issue) keepGreatest(requests, e.r, e, { issue, file: lane?.issue ? file : null });
}

function addRequest(s, { e, file }, rates, lanes) {
  s.requests += 1;
  e.t.forEach((v, k) => (s.tokens[k] += v));
  const c = entryPrice(e, rates);
  if (c == null) s.unpriced += 1;
  else s.costUsd += c;
  if (file) {
    if (c != null) s.agentCostUsd += c;
    if (!lanes.has(file)) s.agents += 1;
    lanes.add(file);
  }
  if (e.d && (!s.first || e.d < s.first)) s.first = e.d;
  if (e.d && (!s.last || e.d > s.last)) s.last = e.d;
}

// Effort and model come from the transcript, never the environment: CLAUDE_EFFORT is whichever session runs the tool.

/** A model as a turn line names it (`claude-opus-5-5`); Claude Code's own `<synthetic>` notices are no model. */
const TURN_MODEL = /^claude-[a-z0-9][a-z0-9.-]*$/;

export function agentRan(lines, prefix = worktreePrefix()) {
  const works = new Set();
  const efforts = {};
  const models = {};
  const seen = new Set();
  let foreign = false;
  for (const line of lines) {
    const j = assistantOf(line);
    if (!j) continue;
    const n = issueOf(j.cwd, prefix);
    if (n) works.add(n);
    if (toolWork(j, prefix, works)) foreign = true;
    const id = requestOf(j) ?? null;
    if (id && seen.has(id)) continue;
    if (id) seen.add(id);
    countTurn(j, efforts, models);
  }
  return { works: [...works], efforts, models, ...(foreign ? { foreign } : {}) };
}

function countTurn(j, efforts, models) {
  if (typeof j.perTurnEffort === 'string' && /^(low|medium|high|xhigh|max)$/.test(j.perTurnEffort)) efforts[j.perTurnEffort] = (efforts[j.perTurnEffort] ?? 0) + 1;
  const m = j.message?.model;
  if (typeof m === 'string' && TURN_MODEL.test(m)) models[m] = (models[m] ?? 0) + 1;
}

/** The one value every counted turn agrees on, else null: none counted, or two (a wrong value is worse than a missing one). */
export const onlyValue = (counts) => {
  const keys = Object.keys(counts ?? {}).filter((k) => counts[k] > 0);
  return keys.length === 1 ? keys[0] : null;
};

const addCounts = (into, from) => {
  for (const [k, v] of Object.entries(from ?? {})) into[k] = (into[k] ?? 0) + v;
  return into;
};

/** Also a path guard: nothing that could walk out of the projects folder. */
export const isSessionId = (value) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(value ?? ''));

/** @param {(d: fs.Dirent) => boolean} keep */
const namesIn = (dir, keep) => entriesOf(dir).filter(keep).map((d) => d.name);

const isDir = (d) => d.isDirectory();

export function subagentFiles({ root = transcriptRoots(), session = null } = {}) {
  const out = [];
  for (const { dir } of projectFolders(root)) {
    for (const s of session ? [session] : namesIn(dir, isDir)) out.push(...agentFiles(path.join(dir, s, 'subagents')));
  }
  return onceEach(out).sort();
}

const agentFiles = (dir) => namesIn(dir, (d) => /^agent-[^/]+\.jsonl$/.test(d.name)).map((name) => path.join(dir, name));

// Claude Code names a project folder after its path, each character but a letter or digit written as `-`.
const carsNamed = (folder, prefix) => [...folder.matchAll(new RegExp(`-${prefix.replace(/[^a-zA-Z0-9]/g, '-')}(\\d+)[a-z]?(?=-|$)`, 'g'))].map((m) => Number(m[1])); // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp -- every character of the prefix but a letter or digit is written as -, so no metacharacter reaches it

const sessionTranscripts = (project) => namesIn(project, (d) => d.name.endsWith('.jsonl') && isSessionId(d.name.slice(0, -'.jsonl'.length)));

const textOf = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
};

// Null for a turn outside this deployment's car worktrees, or turns in two of them.
function onlyCarOf(file, prefix) {
  const cars = new Set();
  for (const line of textOf(file).split('\n')) {
    const j = assistantOf(line);
    if (!j) continue;
    const n = issueOf(j.cwd, prefix);
    if (!n || isForeign(j.cwd, prefix)) return null;
    cars.add(n);
  }
  return cars.size === 1 ? [...cars][0] : null;
}

/** A car's top-level session transcripts (#2109): a session started in its worktree whose every turn stayed there; `car` null, any car's. */
export function laneSessionFiles({ root = transcriptRoots(), car = null, prefix = worktreePrefix() } = {}) {
  const out = [];
  for (const { name: project, dir } of projectFolders(root)) {
    const named = carsNamed(project, prefix);
    if (!named.length || (car != null && !named.includes(Number(car)))) continue;
    for (const name of sessionTranscripts(dir)) {
      const file = path.join(dir, name);
      const only = onlyCarOf(file, prefix);
      if (only != null && (car == null || only === Number(car))) out.push(file);
    }
  }
  return onceEach(out).sort();
}

export function developerRuns({ root = transcriptRoots(), session = null, describe = descriptionOf, files = null, deployment = deploymentOf(), prefix = worktreePrefix(deployment) } = {}) {
  const byCar = new Map();
  const lanes = files || session ? [] : laneSessionFiles({ root, prefix });
  for (const file of files ?? [...subagentFiles({ root, session }).filter(notHelper(lanes)), ...lanes]) {
    let lines;
    try {
      lines = fs.readFileSync(file, 'utf8').split('\n');
    } catch {
      continue;
    }
    const ran = agentRan(lines, prefix);
    const { issue } = laneCar({ description: describe(file), works: ran.works, foreign: ran.foreign === true });
    if (!issue) continue;
    if (!byCar.has(issue)) byCar.set(issue, { efforts: {}, models: {}, files: [] });
    const car = byCar.get(issue);
    addCounts(car.efforts, ran.efforts);
    addCounts(car.models, ran.models);
    car.files.push(file);
  }
  return byCar;
}

// A top-level session's own subagents are its helpers, never a lane of their own.
const notHelper = (lanes) => (file) => !lanes.some((l) => file.startsWith(`${l.replace(/\.jsonl$/, '')}${path.sep}`));

// Only a file whose description names the car or whose text names its worktree is read in full.
function subagentRan(car, lanes, { root, describe, prefix }) {
  const files = subagentFiles({ root }).filter(notHelper(lanes)).filter((f) => describedCar(describe(f)) === car || textOf(f).includes(`${prefix}${car}`));
  return developerRuns({ root, describe, prefix, files }).has(car);
}

// Null means the row says nothing of the developer, and cars_latest keeps an earlier row's value. CLAUDE_EFFORT is never read.
/** @param {{ env?: NodeJS.ProcessEnv, car?: number | null, root?: string | string[], describe?: typeof descriptionOf, deployment?: string | null }} [opts] */
export function developerRan({ env = process.env, car = null, root = transcriptRoots(env), describe = descriptionOf, deployment } = {}) {
  const session = env?.CLAUDE_CODE_SESSION_ID;
  if (!isSessionId(session) || !(Number(car) > 0)) return null;
  const named = deployment === undefined ? deploymentOf(env) : deployment;
  const prefix = worktreePrefix(named, declaredPrefix(env));
  const runOf = (from) => developerRuns({ root, describe, deployment: named, prefix, ...from }).get(Number(car));
  const lanes = laneSessionFiles({ root, car: Number(car), prefix });
  // #2109: the car's own top-level session is its developer, its subagents helpers; any session's subagent that ran the car beats a top-level session.
  const run = lanes.some((f) => path.basename(f) === `${session}.jsonl`) ? runOf({ files: lanes }) : (runOf({ session }) ?? (subagentRan(Number(car), lanes, { root, describe, prefix }) ? undefined : runOf({ files: lanes })));
  if (!run) return null;
  return { developerEffort: onlyValue(run.efforts), developerModel: onlyValue(run.models), effortTurns: turnsSaid(run.efforts) };
}

// Its presence tells cars_latest the row read the transcript: disagreeing turns (null effort) then replace an earlier level.
export const turnsSaid = (counts) => {
  const entries = Object.entries(counts ?? {}).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return entries.length ? entries.map(([k, n]) => `${k} ${n}`).join(', ') : null;
};
