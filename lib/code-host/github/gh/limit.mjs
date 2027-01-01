// @ts-check
// #2288: which GitHub limit refused a call and until when, in words, and the machine's record of it: one file per host and
// resource in the state folder's gh-limit/, written by run.mjs, read by the health tool alone.
import fs from 'node:fs';
import path from 'node:path';

import { deploymentOf, readJson, stateDir, underTest } from '../../../files.mjs';
import { HOST } from '../web.mjs';

const LIMIT_DIR = 'gh-limit';
const PROBE_MS = 10_000;
const TURNS = /^rest-turns-(\d{4}-\d\d-\d\d)\.jsonl$/;
const TURNS_KEPT_MS = 30 * 24 * 3600_000;
const NAMES = Object.freeze({ graphql: 'GraphQL', core: 'REST', search: 'search', code_search: 'code search' });
const GRAPHQL = /^(?:issue|pr|project) |^(?:repo|label|release) list\b|^repo (?:view|create)\b/;
const REST = /^(?:run|workflow|release|secret|variable|cache|ruleset|label|repo) /;

/** @typedef {keyof typeof NAMES} Resource */
/** @typedef {{ limit: number, remaining: number, reset: number }} Budget */
/** @typedef {Partial<Record<Resource, Budget>>} Budgets `gh api rate_limit`'s resources */
/**
 * `budget`: the resource's hourly one is spent, `until` its reset; `secondary`: GitHub's other limit, with no known end;
 * null: not known which.
 * @typedef {{ kind: 'budget' | 'secondary' | null, host: string, resource: Resource | null, until: string | null, retryMs: number | null, left: Budget | null }} Limit
 */
/** @typedef {{ host: string, resource: Resource, kind: Limit['kind'], since: string, until: string | null, tool: string, seen: string }} LimitRecord `seen`: its newest refusal */

/** @param {string} endpoint @returns {Resource | null} */
function ofEndpoint(endpoint) {
  const at = endpoint.replace(/^https:\/\/[^/]+/, '').replace(/^\/(?:api\/(?:v3\/)?)?/, '');
  if (/^graphql\b/.test(at)) return 'graphql';
  if (/^search\/code\b/.test(at)) return 'code_search';
  if (/^search\//.test(at)) return 'search';
  return /^rate_limit\b/.test(at) ? null : 'core';
}

/** The budget a gh command spends; null where none is known, which proves nothing either way. @param {string[]} args @returns {Resource | null} */
export function resourceOf(args) {
  if (args[0] === 'api') return ofEndpoint(args.find((a) => /^(?:https:\/\/|\/?(?:graphql|rate_limit)$|\/?search\/)/.test(a)) ?? '');
  if (args[0] === 'search') return args[1] === 'code' ? 'code_search' : 'search';
  const command = `${args.slice(0, 2).join(' ')} `;
  if (GRAPHQL.test(command)) return 'graphql';
  return REST.test(command) ? 'core' : null;
}

/** The host the command names, by its flag or its endpoint's URL; null for gh's own. @param {string[]} args @returns {string | null} */
function hostnameIn(args) {
  const i = args.findIndex((a) => /^--hostname(?:=|$)/.test(a));
  if (i >= 0) return args[i].slice('--hostname='.length) || args[i + 1] || null;
  const url = args[0] === 'api' ? args.find((a) => a.startsWith('https://')) : undefined;
  return url ? url.slice('https://'.length).split('/', 1)[0].replace(/^api\./, '') : null;
}

/** @param {string[]} args */
const hostOf = (args) => hostnameIn(args) ?? HOST;

/**
 * GitHub's own count, which the read itself does not spend; null where it gives none.
 * @param {(args: string[], timeout: number) => string} gh @param {string[]} args the refused command @param {number} timeout @returns {Budgets | null}
 */
export function readBudgets(gh, args, timeout) {
  const host = hostnameIn(args);
  try {
    return JSON.parse(gh(['api', 'rate_limit', ...(host ? ['--hostname', host] : [])], Math.min(timeout, PROBE_MS))).resources ?? null;
  } catch {
    return null;
  }
}

/** gh prints an answer's headers on stdout under --include alone. @param {any} error @returns {number | null} */
function retryAfter(error) {
  const out = String(error?.stdout ?? '');
  const head = /^HTTP\//.test(out) ? out.split(/\r?\n\r?\n/, 1)[0] : '';
  const m = /\bretry[- ]after:?\s+(\d+)/i.exec(`${head}\n${error?.stderr ?? ''}`);
  return m && Number(m[1]) > 0 ? Number(m[1]) * 1000 : null;
}

/** @param {string[]} args @param {any} error @param {Budgets | null} budgets @returns {Limit} */
export function limitOf(args, error, budgets) {
  const said = String(error?.stderr ?? '');
  // A command may spend two budgets; gh names the URL of the one REST refused.
  const url = /\((https:\/\/[^)\s]+)\)/.exec(said)?.[1];
  const resource = url ? ofEndpoint(url) : resourceOf(args);
  const left = (resource && budgets?.[resource]) ?? null;
  const base = { host: hostOf(args), resource, left, until: null, retryMs: retryAfter(error) };
  if (left?.remaining === 0) return { ...base, kind: 'budget', until: new Date(left.reset * 1000).toISOString() };
  return { ...base, kind: left || /secondary rate|abuse detection|submitted too quickly/i.test(said) ? 'secondary' : null };
}

/** GitHub counts searches by the minute, the rest by the hour. @param {Resource | null} resource */
const unitOf = (resource) => (resource?.includes('search') ? 'per-minute' : 'hourly');
/** @param {Resource | null} resource */
const budgetName = (resource) => `${unitOf(resource)} ${resource ? `${NAMES[resource]} ` : ''}budget`;
/** @param {string | null} until */
const untilWords = (until) => (until ? ` until ${until.slice(11, 16)} UTC` : '');

/** @param {Pick<Limit, 'kind' | 'resource' | 'until' | 'left'>} l */
export function limitWords({ kind, resource, until, left }) {
  if (kind === 'budget') return `the ${budgetName(resource)} is spent${untilWords(until)}`;
  if (kind === null) return "GitHub's rate limit";
  return `GitHub's secondary limit${left ? ` (the ${unitOf(resource)} budget has ${left.remaining} of ${left.limit} left)` : ''}`;
}

/** @param {Pick<Limit, 'kind' | 'resource' | 'until'>} l @param {string} held what it holds */
export const holdWords = ({ kind, resource, until }, held) =>
  kind === 'budget' ? `the ${budgetName(resource)} holds ${held}${untilWords(until)}` : `GitHub's ${kind === 'secondary' ? 'secondary' : 'rate'} limit holds ${held}`;

/** How long to wait before the next try; `next` where GitHub does not say. @param {Limit} l @param {number} next @param {number} now */
export function waitFor({ kind, until, retryMs }, next, now) {
  const reset = kind === 'budget' ? Date.parse(String(until)) - now : 0;
  return reset > 0 ? reset : (retryMs ?? next);
}

/** The state folder the records live in; null under a test and where it is not known. @param {NodeJS.ProcessEnv} env @returns {string | null} */
export function limitHome(env) {
  if (underTest(process.env) || underTest(env)) return null;
  try {
    return stateDir(undefined, deploymentOf(env));
  } catch {
    return null;
  }
}

/** @param {string} dir @param {string} host @param {Resource} resource */
const fileOf = (dir, host, resource) => path.join(dir, LIMIT_DIR, `${host.replace(/[^\w.-]/g, '_')}-${resource}.json`);

/** A spent budget ends at its reset; any other limit stands until its resource answers. @param {LimitRecord} r @param {number} now */
export const standing = (r, now) => !(r.kind === 'budget' && r.until && Date.parse(r.until) <= now);

/** Those that stand, as the port says a limit. @param {readonly LimitRecord[]} records @param {number} now @returns {import('../../port.mjs').HostLimit[]} */
export const standingLimits = (records, now) =>
  records.filter((l) => standing(l, now)).map((l) => ({ id: `${l.host}:${l.resource}:${l.since}`, what: `${l.host} limits ${l.resource}: ${limitWords({ ...l, left: null })}, met by ${l.tool}`, since: l.since }));

/** One incident keeps its `since` while the same limit stands; a refusal of unknown kind is the standing one's. @param {string} dir @param {Limit} limit @param {{ now: number, tool?: string }} o */
export function recordLimit(dir, { host, resource, kind, until }, { now, tool = path.basename(process.argv[1] ?? 'gh') }) {
  if (!resource) return;
  const file = fileOf(dir, host, resource);
  const seen = new Date(now).toISOString();
  /** @type {LimitRecord | null} */
  const was = readJson(file, null);
  const same = was && standing(was, now) && (kind === null || kind === was.kind) ? was : null;
  const record = { host, resource, kind, since: seen, until, ...(same && { kind: same.kind, since: same.since, until: until ?? same.until }), tool, seen };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const part = `${file}.${process.pid}.part`;
  fs.writeFileSync(part, JSON.stringify(record));
  fs.renameSync(part, file);
}

/**
 * A call answered clears the limit of a resource it spent alone, and only where it began after the newest refusal. The
 * record is moved aside before it is judged, so a refusal recorded meanwhile is put back, never deleted.
 * @param {string} dir @param {string[]} args @param {Resource} resource @param {number} began
 */
export function clearLimit(dir, args, resource, began) {
  const file = fileOf(dir, hostOf(args), resource);
  const over = (/** @type {string} */ at) => Date.parse(readJson(at, null)?.seen) < began;
  if (!over(file)) return;
  const aside = `${file}.${process.pid}.cleared`;
  fs.renameSync(file, aside);
  try {
    if (!over(aside)) fs.linkSync(aside, file);
  } finally {
    fs.rmSync(aside, { force: true });
  }
}

/** @param {string} file @returns {LimitRecord[]} none where it was cleared since it was listed */
function recordIn(file) {
  try {
    return [JSON.parse(fs.readFileSync(file, 'utf8'))];
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return [];
    throw error;
  }
}

/** Every record kept, one no longer standing too; throws as fs does. @param {string} dir the state folder @returns {LimitRecord[]} */
export function limitRecords(dir) {
  const home = path.join(dir, LIMIT_DIR);
  const names = fs.existsSync(home) ? fs.readdirSync(home).filter((n) => n.endsWith('.json')) : [];
  return names.flatMap((n) => recordIn(path.join(home, n)));
}

/**
 * #2289: one line a call GraphQL left unanswered and REST answered, in a file a UTC day, kept 30 days: appended, so two tools
 * at once never lose one. @param {string} dir @param {string[]} args @param {{ why: string, now: number, tool?: string }} o
 */
export function recordTurn(dir, args, { why, now, tool = path.basename(process.argv[1] ?? 'gh') }) {
  const home = path.join(dir, LIMIT_DIR);
  const at = new Date(now).toISOString();
  const file = path.join(home, `rest-turns-${at.slice(0, 10)}.jsonl`);
  if (!fs.existsSync(file)) {
    fs.mkdirSync(home, { recursive: true });
    const old = fs.readdirSync(home).filter((n) => Date.parse(TURNS.exec(n)?.[1] ?? '') < now - TURNS_KEPT_MS);
    for (const n of old) fs.rmSync(path.join(home, n), { force: true });
  }
  fs.appendFileSync(file, `${JSON.stringify({ at, host: hostOf(args), over: 'rest', why, command: args.slice(0, 2).join(' '), tool })}\n`);
}
