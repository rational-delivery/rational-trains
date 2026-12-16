#!/usr/bin/env node
// @ts-check
//   node rational-trains/ci/ci-status.mjs --sha <full commit id> [--wait] [--branch <name>]
// One commit's reading of the product's CI (RT_TEST_SOURCE=ci:<file>.json, #1193) as one JSON line; --wait waits the
// declared minutes, --branch writes it where a cloud run's record goes. Exit 0 passed; 1 not passed; 2 no CI source; 64 usage.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';

import { isMain } from '../cloud-reviewer/lib/main.mjs';
import { config } from '../lib/config.mjs';
import { readJson } from '../lib/files.mjs';
import { ConfigError, loadSettings, REPO_ROOT } from '../lib/settings.mjs';
import { tableProblems } from '../lib/seams/validate.mjs';
import { refusalOf } from './needs-preflight.mjs';
import { ghJson } from '../quality/gh.mjs';

const CI = 'ci:';
export const MINUTES = 30;
const POLL_MS = 30_000;
const PAGES = 10;
const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
// The worst first: a failed required check fails, then one never run holds, then one still running waits, then one never reported.
const WORST = Object.freeze(['failed', 'not run', 'pending', 'missing', 'passed']);
const VERDICTS = Object.freeze({ passed: ['PASSED', 0], failed: ['FAILED', 1], 'not run': ['NOT RUN', null], pending: ['PENDING', null], missing: ['MISSING', null] });
const STATUS = Object.freeze({ success: 'passed', pending: 'pending' });
const UNREAD = Object.freeze({});
const USAGE = 'usage: node rational-trains/ci/ci-status.mjs --sha <full commit id> [--wait] [--branch <name>]';
const SELF_HOSTED = 'self-hosted';

/** @typedef {'passed' | 'failed' | 'pending' | 'not run'} Seen */
/**
 * `workflow` its producer, `run` its check suite, `attempt` its workflow run's attempt (Actions alone), `job` its check run (#1823);
 * `noRunner`, on a queued job, why the host proved no online runner can take it (#2155); `refused`, the needs its job's
 * preflight refused on this commit, run and attempt, which make it not run, never red (#2169).
 * @typedef {{ name: string, sha: string, state: Seen, conclusion: string, url: string, workflow?: string, run?: number, attempt?: number | null, job?: number, noRunner?: string, refused?: string[] }} HostCheck
 */
/** @typedef {{ name: string, online: boolean, labels: string[] }} Runner */
/** @typedef {{ name: string, required: boolean, state: Seen | 'missing', conclusion: string, url: string, noRunner?: string }} Check */
/** @typedef {{ source: 'ci', sha: string, state: Seen | 'missing', reason: string, checks: Check[] }} CiResult */
/** @typedef {{ kind: 'ci', checks: readonly string[], timeoutMinutes: number, host: string }} CiSource */
/** @typedef {CiSource | { kind: 'cloud' }} TestSource */
/** @typedef {(sha: string) => HostCheck[] | Promise<HostCheck[]>} Host */
/** @typedef {{ read: (sha: string) => Promise<CiResult> }} Reader */

/**
 * RT_TEST_SOURCE: unset or cloud is the cloud run; ci:<file>.json is the CI declaration, held to tests.schema.json's ci table.
 * @param {string | null | undefined} value @param {string} [root] @returns {Readonly<TestSource>}
 */
export function testSource(value, root = REPO_ROOT) {
  if (!value?.startsWith(CI)) return Object.freeze({ kind: 'cloud' });
  const file = value.slice(CI.length);
  const at = path.resolve(root, file);
  const doc = readJson(at, UNREAD);
  if (doc === UNREAD) throw new ConfigError(`RT_TEST_SOURCE names ${file}, which ${fs.existsSync(at) ? 'is not JSON' : 'does not exist'}`);
  const problems = tableProblems(doc, 'tests.schema.json', 'ci');
  /** @type {string[]} */
  const checks = problems.length ? [] : doc.checks;
  checks.filter((n, i) => checks.indexOf(n) !== i).forEach((n) => problems.push(`$.checks: ${n} is named twice`));
  if (problems.length) throw new ConfigError(`${file} (RT_TEST_SOURCE) breaks the tests seam's ci table:\n${problems.join('\n')}`);
  return Object.freeze({ kind: 'ci', checks: Object.freeze([...checks]), timeoutMinutes: doc.timeoutMinutes ?? MINUTES, host: doc.host ?? 'github' });
}

/** Every page of one list the host pages by 100, at most PAGES. @param {(args: string[]) => any} gh @param {string} url @param {string} key @returns {any[]} */
export function pagesOf(gh, url, key) {
  const pages = [];
  for (let page = 1; page <= PAGES; page += 1) {
    const body = gh(['api', `${url}${url.includes('?') ? '&' : '?'}per_page=100&page=${page}`]);
    pages.push(body);
    const seen = pages.reduce((n, p) => n + (p?.[key]?.length ?? 0), 0);
    if (!body?.[key]?.length || seen >= Number(body.total_count)) break;
  }
  return pages;
}

/** A cancelled run was not run, never a red test (#2155). @param {{ status?: string, conclusion?: string | null }} run @returns {Seen} */
const runState = (run) => (run.status !== 'completed' ? 'pending' : run.conclusion === 'success' ? 'passed' : run.conclusion === 'cancelled' ? 'not run' : 'failed');

/**
 * Why no runner can take a queued job, or null where one may: only a job that asks for a self-hosted pool, read against
 * the whole of the runners it could take (`inventory` null where that whole is not known), proves it (#2155).
 * @param {string[]} labels @param {Runner[] | null} inventory @returns {string | null}
 */
export function noRunnerOf(labels, inventory) {
  const wanted = labels.map((l) => l.toLowerCase());
  if (!inventory || !wanted.includes(SELF_HOSTED)) return null;
  const carries = (/** @type {Runner} */ r) => wanted.every((l) => r.labels.some((x) => x.toLowerCase() === l));
  if (inventory.some((r) => r.online && carries(r))) return null;
  const listed = inventory.map((r) => `${r.name} ${r.online ? 'online' : 'offline'} (${r.labels.join(', ')})`).join('; ');
  return `queued, and no online runner carries ${labels.join(', ')}; the runners: ${listed || 'none'}`;
}

/**
 * The repository's self-hosted runners when they are every runner its jobs could take: an owner that is a user has no
 * organisation's or enterprise's runners, and every page is read; else null.
 * @param {(args: string[]) => any} gh @param {string} repo @returns {Runner[] | null}
 */
function inventoryOf(gh, repo) {
  try {
    if (gh(['api', `repos/${repo}`])?.owner?.type !== 'User') return null;
    const pages = pagesOf(gh, `repos/${repo}/actions/runners`, 'runners');
    const runners = pages.flatMap((p) => p?.runners ?? []);
    if (!(runners.length >= Number(pages[0]?.total_count))) return null;
    return runners.map((r) => ({ name: String(r.name), online: r.status === 'online', labels: (r.labels ?? []).map((/** @type {{ name: unknown }} */ l) => String(l.name)) }));
  } catch {
    return null;
  }
}

/** The labels a job asks for; none where they cannot be read. @param {(args: string[]) => any} gh @param {string} repo @param {number | undefined} job @returns {string[]} */
function labelsOf(gh, repo, job) {
  try {
    return (gh(['api', `repos/${repo}/actions/jobs/${job}`])?.labels ?? []).map(String);
  } catch {
    return [];
  }
}

/** Each queued Actions job of a self-hosted pool that no online runner can take says so; the inventory is read once, and only then. @param {HostCheck[]} runs @param {(args: string[]) => any} gh @param {string} repo */
function markRunnerless(runs, gh, repo) {
  /** @type {Runner[] | null | undefined} */
  let inventory;
  for (const c of runs.filter((r) => r.state === 'pending' && r.conclusion === 'queued' && r.workflow?.startsWith('workflow:'))) {
    const labels = labelsOf(gh, repo, c.job);
    if (!labels.some((l) => l.toLowerCase() === SELF_HOSTED)) continue;
    if (inventory === undefined) inventory = inventoryOf(gh, repo);
    const why = noRunnerOf(labels, inventory);
    if (why) c.noRunner = why;
  }
  return runs;
}

/**
 * A failed job whose own preflight refused a need on this very commit, workflow run and attempt was not run (#2169): the
 * marker is read from the job's check run alone, so another job's or an earlier attempt's refusal never classifies it, and
 * annotations that cannot be read leave it red.
 * @param {HostCheck} c @param {{ id: number }} flow @param {(args: string[]) => any} gh @param {string} repo @returns {HostCheck}
 */
function refusedOrRed(c, flow, gh, repo) {
  try {
    const found = (gh(['api', `repos/${repo}/check-runs/${c.job}/annotations?per_page=100`]) ?? []).map(refusalOf);
    const r = found.find((x) => x && x.sha === c.sha && x.run === Number(flow.id) && x.attempt === c.attempt);
    return r ? { ...c, state: 'not run', conclusion: r.why, refused: r.needs } : c;
  } catch {
    return c;
  }
}

/**
 * GitHub's combined status and every check run of one commit, each with its run, attempt and job, through gh's own login:
 * the one host function, so another host's commit-status API is one more of these.
 * @param {string} sha @param {{ gh?: (args: string[]) => any, repo?: string }} [o] @returns {HostCheck[]}
 */
export function github(sha, { gh = ghJson, repo = config().repo } = {}) {
  const at = `repos/${repo}/commits/${sha}`;
  const statuses = pagesOf(gh, `${at}/status`, 'statuses').flatMap((p) => (p?.statuses ?? []).map((s) => ({ name: s.context, sha: p.sha, state: STATUS[s.state] ?? 'failed', conclusion: s.state, url: s.target_url ?? '', workflow: 'status' })));
  const flows = new Map(pagesOf(gh, `repos/${repo}/actions/runs?head_sha=${sha}`, 'workflow_runs').flatMap((p) => p?.workflow_runs ?? []).map((w) => [w.check_suite_id, w]));
  const rerun = [...flows.values()].filter((w) => w.run_attempt > 1);
  const attempts = new Map(rerun.flatMap((w) => pagesOf(gh, `repos/${repo}/actions/runs/${w.id}/jobs?filter=all`, 'jobs').flatMap((p) => p?.jobs ?? [])).map((j) => [j.id, j.run_attempt]));
  const runs = pagesOf(gh, `${at}/check-runs?filter=all`, 'check_runs').flatMap((p) => (p?.check_runs ?? []).map((r) => {
    const flow = flows.get(r.check_suite?.id);
    const attempt = !flow ? null : flow.run_attempt > 1 ? (attempts.get(r.id) ?? 0) : 1;
    /** @type {HostCheck} */
    const c = { name: r.name, sha: r.head_sha, state: runState(r), conclusion: r.conclusion ?? r.status, url: r.html_url ?? r.details_url ?? '', workflow: flow ? `workflow:${flow.workflow_id}` : `app:${r.app?.slug ?? ''}`, run: Number(r.check_suite?.id) || 0, attempt, job: Number(r.id) || 0 };
    return flow && r.conclusion === 'failure' && r.output?.annotations_count > 0 ? refusedOrRed(c, flow, gh, repo) : c;
  }));
  return [...statuses, ...markRunnerless(runs, gh, repo)];
}

/** A run, then its attempt; a check run of no workflow by itself, since a re-requested one is a new check run. @param {HostCheck} c */
const rankOf = (c) => [c.run ?? 0, c.attempt ?? c.job ?? 0];

/**
 * The executions that stand: a newer run of a workflow, or a later attempt of that run, supersedes the earlier executions
 * of a name, and same-named jobs of one attempt (matrix entries) each stand (#1823).
 * @param {HostCheck[]} found @returns {HostCheck[]}
 */
export function current(found) {
  const keyOf = (/** @type {HostCheck} */ c) => `${c.workflow ?? ''}\u0000${c.name}`;
  const later = (/** @type {number[]} */ a, /** @type {number[]} */ b) => a[0] - b[0] || a[1] - b[1];
  /** @type {Map<string, number[]>} */
  const top = new Map();
  for (const c of found) {
    const seen = top.get(keyOf(c));
    if (!seen || later(rankOf(c), seen) > 0) top.set(keyOf(c), rankOf(c));
  }
  return found.filter((c) => later(rankOf(c), /** @type {number[]} */ (top.get(keyOf(c)))) === 0);
}

/** @type {Readonly<Record<string, Host>>} */
const HOSTS = Object.freeze({ github: (sha) => github(sha) });

/** The worst of a name's states; none reported is missing. @param {string[]} states @returns {Check['state']} */
const worst = (states) => /** @type {Check['state']} */ (WORST.find((s) => states.includes(s)) ?? 'missing');

/**
 * One commit's checks against the required names: passed only when every one completed with success on this commit. A
 * check of another commit is no evidence, one not required never decides, and two of one name that stand count the worse.
 * @param {HostCheck[]} found @param {string} sha @param {readonly string[]} required @returns {CiResult}
 */
export function normalise(found, sha, required) {
  const own = current(found.filter((c) => c.sha === sha));
  const of = (/** @type {string} */ name) => {
    const all = own.filter((c) => c.name === name);
    const state = worst(all.map((c) => c.state));
    const shown = all.find((c) => c.state === state);
    return { name, required: true, state, conclusion: shown?.conclusion ?? 'not reported', url: shown?.url ?? '', ...(shown?.noRunner ? { noRunner: shown.noRunner } : {}) };
  };
  const others = own.filter((c) => !required.includes(c.name)).map(({ name, state, conclusion, url }) => ({ name, required: false, state, conclusion, url }));
  const checks = [...required.map(of), ...others];
  const state = worst(checks.filter((c) => c.required).map((c) => c.state));
  const short = checks.filter((c) => c.required && c.state !== 'passed').map((c) => `${c.name} ${c.conclusion}`);
  return { source: 'ci', sha, state, reason: short.length ? `on ${sha.slice(0, 7)}: ${short.join(', ')}` : '', checks };
}

/**
 * One read of the host for one commit, given whole; a host that cannot be read is missing, never passed.
 * @param {CiSource} source @param {Host} [host] @returns {Readonly<Reader>}
 */
export function ciChecks(source, host = HOSTS[source.host]) {
  return Object.freeze({
    read: async (/** @type {string} */ sha) => {
      if (!FULL_SHA.test(sha)) throw new ConfigError(`${sha} is not a full commit id: the evidence is one commit's, never a branch's or a short id's`);
      try {
        return normalise(await host(sha), sha, source.checks);
      } catch (error) {
        return { ...normalise([], sha, source.checks), reason: `the host could not be read: ${/** @type {Error} */ (error).message}` };
      }
    },
  });
}

/** The required checks a wait was for whose runner is not there. @param {CiResult} result */
const runnerless = (result) => result.checks.filter((c) => c.required && c.noRunner).map((c) => `${c.name} ${c.noRunner}`);

/**
 * The same reader, read again until a required check fails or was not run or every one passes, or `minutes` pass: one
 * still pending or not reported then reads missing, never passed, and says when it waited for a runner that is not there.
 * @param {Reader} reader @param {number} minutes @param {{ now?: () => number, sleep?: (ms: number) => Promise<unknown>, pollMs?: number }} [clock]
 * @returns {Readonly<Reader>}
 */
export function patient(reader, minutes, { now = Date.now, sleep = delay, pollMs = POLL_MS } = {}) {
  return Object.freeze({
    read: async (/** @type {string} */ sha) => {
      const until = now() + minutes * 60_000;
      for (;;) {
        const result = await reader.read(sha);
        if (['passed', 'failed', 'not run'].includes(result.state)) return result;
        const absent = runnerless(result);
        if (now() >= until) return { ...result, state: /** @type {const} */ ('missing'), reason: `not settled after ${minutes} min${absent.length ? `, waiting for a runner that is not there (${absent.join('; ')})` : ''}, ${result.reason}` };
        await sleep(Math.min(pollMs, until - now()));
      }
    },
  });
}

/**
 * The record a cloud run leaves for its branch (cloud-test.sh's cache file), from a CI reading: queue-skip's carLastRun and
 * car-report's test line read it as they read a run's, and the journal's row its runner, ci, on the declared forge (#2168).
 * Its run id carries milliseconds and a random suffix: two readings of one commit in the same second are two rows, never one
 * insert id (#1307).
 * @param {CiResult} result @param {string} branch @param {{ host?: string | null, at?: Date, suffix?: string }} [o] host: the CiSource's
 */
export function cacheRecord(result, branch, { host = null, at = new Date(), suffix = randomBytes(3).toString('hex') } = {}) {
  const [verdict, exit] = VERDICTS[result.state];
  const linked = result.checks.filter((c) => c.required && c.url);
  const shown = linked.find((c) => c.state !== 'passed') ?? linked[0];
  const tag = branch.replace(/[^A-Za-z0-9_.-]/g, '-').slice(0, 100);
  const run = `${at.toISOString().slice(0, 23).replace(/[:.]/g, '-')}Z_${tag}_${result.sha.slice(0, 7)}_ci_${suffix}`;
  return { source: 'ci', run, commit: result.sha, branch, coverageBuild: false, verdict, exit, report: shown?.url || null, runner: 'ci', runnerLocation: host, ci: result };
}

/** @param {string} branch */
const cloudCache = async (branch) => (await import('../train/queue-skip.mjs')).cloudRunCache(branch);

/** @param {string[]} argv @returns {{ sha?: string, wait?: boolean, branch?: string }} */
function argsOf(argv) {
  try {
    return parseArgs({ args: argv, options: { sha: { type: 'string' }, wait: { type: 'boolean' }, branch: { type: 'string' } } }).values;
  } catch {
    return {};
  }
}

/**
 * @param {string[]} argv
 * @param {{ print?: (s: string) => void, warn?: (s: string) => void, source?: () => TestSource, host?: Host, cacheOf?: (branch: string) => Promise<string> }} [io]
 */
export async function main(argv, { print = (s) => process.stdout.write(`${s}\n`), warn = (s) => process.stderr.write(`${s}\n`), source = () => testSource(loadSettings().get('testSource')), host, cacheOf = cloudCache } = {}) {
  const args = argsOf(argv);
  if (!FULL_SHA.test(args.sha ?? '')) {
    warn(USAGE);
    return 64;
  }
  let ci;
  try {
    ci = source();
  } catch (error) {
    warn(`ci-status: ${/** @type {Error} */ (error).message}`);
    return 2;
  }
  if (ci.kind !== 'ci') {
    warn('ci-status: RT_TEST_SOURCE names no CI declaration (ci: and a .json file): the cloud run is the test source');
    return 2;
  }
  const once = ciChecks(ci, host);
  const result = await (args.wait ? patient(once, ci.timeoutMinutes) : once).read(String(args.sha));
  if (args.branch) {
    const file = await cacheOf(args.branch);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(cacheRecord(result, args.branch, { host: ci.host }), null, 2)}\n`);
  }
  print(JSON.stringify(result));
  return result.state === 'passed' ? 0 : 1;
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
