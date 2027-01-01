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

import { isMain } from '../lib/main.mjs';
import { ciOf, github } from '../lib/code-host/ci-hosts.mjs';
import { current } from '../lib/code-host/port.mjs';
import { readJson } from '../lib/files.mjs';
import { ConfigError, loadSettings, REPO_ROOT } from '../lib/settings.mjs';
import { tableProblems } from '../lib/seams/validate.mjs';

export { current, github };

const CI = 'ci:';
export const MINUTES = 30;
const POLL_MS = 30_000;
const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
// The worst first: a failed required check fails, then one never run holds, then one still running waits, then one never reported.
const WORST = Object.freeze(['failed', 'not run', 'pending', 'missing', 'passed']);
const VERDICTS = Object.freeze({ passed: ['PASSED', 0], failed: ['FAILED', 1], 'not run': ['NOT RUN', null], pending: ['PENDING', null], missing: ['MISSING', null] });
const UNREAD = Object.freeze({});
const USAGE = 'usage: node rational-trains/ci/ci-status.mjs --sha <full commit id> [--wait] [--branch <name>]';

/** @typedef {import('../lib/code-host/port.mjs').Seen} Seen */
/** @typedef {import('../lib/code-host/port.mjs').HostCheck} HostCheck */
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

/** The declared host's checks through its CI port; a refusal throws what its runner threw. @param {string} name @returns {Host} */
const hostOf = (name) => (sha) => {
  const read = ciOf(name).checks(sha);
  if (read.ok) return read.value;
  throw /** @type {import('../lib/code-host/port.mjs').Refusal} */ (read).cause;
};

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
export function ciChecks(source, host = hostOf(source.host)) {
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
