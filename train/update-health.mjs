#!/usr/bin/env node
// @ts-check
//   node train/update-health.mjs --worktree <dir>        (rational-trains/train/update-health.mjs in a product's copy)
// The activated release's health (#948): its system smoke, the dispatcher's dry run and the gate's check, each from <dir>.
// Its last line is one JSON line; 0 passed or unknown, 1 failed, 2 usage.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { systemFolderOf } from '../ci/system-smoke.mjs';
import { isMain } from '../lib/main.mjs';
import { scrub } from '../cloud-reviewer/lib/scrub.mjs';
import { activationFile, readJson, trainLock } from '../lib/files.mjs';
import { ownVersion } from '../lib/settings.mjs';
import { record } from '../quality/record.mjs';
import { HEALTH_FILE, healthHeld } from './activate.mjs';
import { config, logLine, writeLog } from './dispatch.mjs';
import { holdForHealth, releaseHealthHold } from './dispatch-pause.mjs';
import { levelOf, notify as notice } from './notify.mjs';

const USAGE = 'node train/update-health.mjs --worktree <dir>';
export const RETRY_MS = 60_000;
export const RETRY_ENV = 'RT_TEST_HEALTH_RETRY_MS';
export { HEALTH_FILE };
export const VERDICTS = Object.freeze({ passed: 'health_passed', unknown: 'health_unknown', failed: 'health_failed' });
const NETWORK = /fetch failed|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|socket hang up|getaddrinfo|could not resolve host|error connecting to|connection (?:refused|reset)|network is unreachable|timed out|\b(?:HTTP|status)\s*:?\s*5\d\d\b|bad gateway|service unavailable|gateway time-?out|usage endpoint unreachable/i;
const SAID = /^(?:FAILED|GATE: |== |\w*Error\b)/;
const LIMIT_MS = Object.freeze({ smoke: 5 * 60_000, 'dry-run': 20 * 60_000, gate: 5 * 60_000 });

/**
 * @typedef {'smoke' | 'dry-run' | 'gate'} Name
 * @typedef {{ status: number | null, stdout: string, stderr: string, timedOut?: boolean }} Ran
 * @typedef {(cmd: string, args: string[], o: { cwd: string, env: NodeJS.ProcessEnv, timeout: number, input?: string }) => Ran} Run
 * @typedef {{ name: Name, cmd: string, args: string[], passes: number[] }} Check
 * @typedef {{ state: 'passed' | 'failed' | 'unknown', said: string }} Read
 * @typedef {Read & { name: Name, runs: number }} Result
 * @typedef {{ version?: string, sha?: string | null, verdict?: string, check?: string | null, at?: string, token?: string | null, pushed?: string | null }} Kept
 * @typedef {{ verdict: string, line: string, lines: string[], failed: Name | null, paused: string | null, pushed: boolean | null, row: Record<string, unknown> | null }} Health  row: null for a result dropped
 */

/** @type {Run} */
const spawnRun = (cmd, args, { cwd, env, timeout, input }) => {
  const r = spawnSync(cmd, args, { cwd, env, timeout, input, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, killSignal: 'SIGKILL' });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr || (r.error ? String(r.error) : ''), timedOut: /** @type {NodeJS.ErrnoException | undefined} */ (r.error)?.code === 'ETIMEDOUT' };
};

/** @param {number} ms */
const pause = (ms) => ms > 0 && Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** @param {string} wt @param {NodeJS.ProcessEnv} env @returns {Check[]} */
function checksOf(wt, env) {
  const sys = path.join(wt, systemFolderOf(wt));
  const gate = env.DISPATCH_GATE ? { cmd: env.DISPATCH_GATE, args: [] } : { cmd: 'bash', args: [path.join(sys, 'train/gate.sh'), '--check'] };
  return [
    { name: 'smoke', cmd: process.execPath, args: [path.join(sys, 'ci/system-smoke.mjs'), '--root', wt], passes: [0] },
    { name: 'dry-run', cmd: process.execPath, args: [path.join(sys, 'train/dispatch.mjs'), '--dry-run', '--health'], passes: [0] },
    { name: 'gate', ...gate, passes: [0, 2] },
  ];
}

/** A failure that reached no network is the release's; one that did not reach it is unknown. @param {Check} check @param {Ran} r @returns {Read} */
export function classify(check, r) {
  const lines = `${r.stdout}\n${r.stderr}`.split('\n').map((l) => l.trim()).filter(Boolean);
  const out = r.stdout.trim().split('\n').at(-1) || `exit ${r.status}`;
  if (r.status != null && check.passes.includes(r.status)) return { state: 'passed', said: scrub(out).slice(0, 200) };
  const said = scrub(lines.find((l) => SAID.test(l)) ?? lines.at(-1) ?? `exit ${r.status}`).slice(0, 200);
  return { state: r.timedOut || NETWORK.test(lines.join('\n')) ? 'unknown' : 'failed', said: r.timedOut ? `timed out: ${said}` : said };
}

/** The test lanes' shorter delay (#1226), never a longer one. @param {NodeJS.ProcessEnv} env @returns {number} */
export function retryMs(env) {
  const set = env[RETRY_ENV] ?? '';
  return /^\d{1,6}$/.test(set) ? Math.min(Number(set), RETRY_MS) : RETRY_MS;
}

/** @param {Check} check @param {(c: Check) => Ran} once @param {(ms: number) => unknown} sleep @param {number} delay @returns {Result} */
function runCheck(check, once, sleep, delay) {
  const first = classify(check, once(check));
  if (first.state !== 'failed') return { name: check.name, runs: 1, ...first };
  sleep(delay);
  return { name: check.name, runs: 2, ...classify(check, once(check)) };
}

/** @param {Result} r */
const resultLine = (r) => `health: ${r.name} ${r.state === 'failed' ? 'FAILED twice, 60 s apart' : r.state === 'unknown' ? 'unknown, the network or a service not reached' : r.runs > 1 ? 'passed on its second run' : 'passed'} (${r.said})`;

/** @param {string} file @param {Kept} kept */
function keep(file, kept) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(kept)}\n`);
  fs.renameSync(tmp, file);
}

/** @param {unknown} error */
const whyOf = (error) => String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0];

/**
 * @typedef {{ c: ReturnType<typeof config>, version: string, deployment: string | null, was: Kept, kept: Kept, lines: string[],
 *   say: (action: string) => void, now: () => Date }} Pass
 * @typedef {{ line: string, paused: string | null, pushed: boolean | null }} Done
 */

/** @param {Pass} x @param {() => string} change @returns {string | null} */
function changed(x, change) {
  try {
    return change();
  } catch (error) {
    x.lines.push(`health: the pause did not change (${whyOf(error)})`);
    return null;
  }
}

/** Held, never over an owner's pause, and one push for the version. @param {Pass} x @param {Result} failed @param {string} mine @param {(message: string) => boolean} notify @returns {Done} */
function onFailure(x, failed, mine, notify) {
  const reason = `health: ${failed.name} after v${x.version}`;
  const paused = changed(x, () => holdForHealth(x.c.stateDir, { reason, token: mine, now: x.now(), say: x.say }));
  if (paused === 'held') x.kept.token = mine;
  /** @type {Record<string, string>} */
  const helds = { held: `the dispatcher is paused (${reason}); the next release's passing check clears it, or dispatch.sh --resume`, owner: "the owner's pause holds, as it was; the failure is recorded beside it" };
  const held = helds[paused ?? ''] ?? 'the dispatcher could not be paused';
  /** @type {boolean | null} */
  let pushed = null;
  if (x.was.pushed === x.version) x.lines.push(`health: no push, one was sent for v${x.version} already`);
  else {
    pushed = notify(`${x.deployment ? `${x.deployment}: ` : ''}Rational Trains v${x.version} failed its health check twice: ${failed.name} (${failed.said}). ${held}.`);
    x.kept.pushed = x.version;
    x.lines.push(pushed ? 'health: one push sent for this version' : 'health: the push was not sent (notify.sh said no); none again for this version');
  }
  return { line: `health: FAILED at ${failed.name} after v${x.version}; ${held}`, paused, pushed };
}

/** @type {Record<string, string>} */
const PASSED_SAID = { cleared: "; the health check's own pause is cleared", kept: "; an owner's pause holds, as it was" };

/** Only its own hold lifted. @param {Pass} x @returns {Done} */
function onPass(x) {
  const token = x.was.token;
  const released = token ? changed(x, () => releaseHealthHold(x.c.stateDir, { token, say: x.say })) : null;
  if (released) x.kept.token = null;
  const paused = released === 'none' ? null : released;
  return { line: `health: passed after v${x.version}${PASSED_SAID[paused ?? ''] ?? ''}`, paused, pushed: null };
}

/**
 * #1046 C5: no lock spans the checks, so a release activated, or a hold taken, meanwhile is never this result's to change.
 * @typedef {{ sha: string | null, version: string, was: Kept }} Stand
 * @param {Stand} a @param {Stand} b
 */
const moved = (a, b) => a.sha !== b.sha || a.version !== b.version || (a.was.token ?? null) !== (b.was.token ?? null);

/** #1046 L4 @param {string} stateDir @param {string | null | undefined} token */
const heldSaid = (stateDir, token) => (healthHeld(stateDir, token) ? "the health check's earlier hold stands, the next tick checks again" : 'nothing paused');

/** @param {Result[]} results */
const verdictOf = (results) => {
  const failed = results.find((r) => r.state === 'failed') ?? null;
  const unknown = results.find((r) => r.state === 'unknown') ?? null;
  return { failed, unknown, first: failed ?? unknown, verdict: failed ? VERDICTS.failed : unknown ? VERDICTS.unknown : VERDICTS.passed };
};

/**
 * Each check from the worktree, a failure classified first: a network's is unknown, a real one run again after 60 s and,
 * failed twice, the dispatcher held (never over an owner's pause) and one push sent for that version. Every verdict is a
 * deployment_health row; a hold of its own is cleared by the next check that passes.
 * @param {{ wt: string, env?: NodeJS.ProcessEnv, run?: Run, sleep?: (ms: number) => unknown, now?: () => Date, token?: () => string,
 *   notify?: (message: string) => boolean, recordImpl?: typeof record }} o
 * @returns {Promise<Health>}
 */
export async function healthCheck({ wt, env = process.env, run = spawnRun, sleep = pause, now = () => new Date(), token = randomUUID, notify, recordImpl = record }) {
  const c = config(env);
  const sys = path.join(wt, systemFolderOf(wt));
  const once = (/** @type {Check} */ check) => run(check.cmd, check.args, { cwd: wt, env: { ...env, RT_PRODUCT_ROOT: wt }, timeout: LIMIT_MS[check.name] });
  const file = path.join(c.stateDir, HEALTH_FILE);
  const stand = () => {
    const head = run('git', ['-C', wt, 'rev-parse', 'HEAD'], { cwd: wt, env, timeout: 30_000 }).stdout.trim();
    /** @type {Kept} */
    const was = readJson(file) ?? {};
    return { sha: /^[0-9a-f]{40}$/.test(head) ? head : null, version: ownVersion(path.join(sys, 'VERSION')) ?? 'unknown', was };
  };
  const before = stand();
  const delay = retryMs(env);
  const results = checksOf(wt, env).map((check) => runCheck(check, once, sleep, delay));
  const { sha, version, was } = stand();
  if (moved(before, { sha, version, was })) {
    const line = `health: dropped, the release or the health hold changed while this check of v${before.version} ran (now v${version}); its result is not applied`;
    return { verdict: VERDICTS.unknown, line, lines: [...results.map(resultLine), line], failed: null, paused: null, pushed: null, row: null };
  }
  const { failed, unknown, first, verdict } = verdictOf(results);
  const at = now().toISOString();
  /** @type {Pass} */
  const x = { c, version, deployment: c.deployment ?? null, was, kept: { ...was, version, sha, verdict, check: first?.name ?? null, at }, lines: results.map(resultLine), now, say: (action) => writeLog(c, logLine(now(), null, null, 'health check', action)) };
  /** @type {Done} */
  let done;
  if (failed) done = onFailure(x, failed, token(), notify ?? ((m) => notice({ kind: 'health', text: m }, { push: (severity) => notifyVia(sys, wt, { ...env, RT_NOTICE_SEVERITY: severity }, run, m), level: levelOf(env) }) === true));
  else if (unknown) done = { line: `health: unknown after v${version} (${unknown.name}: ${unknown.said}); ${heldSaid(c.stateDir, was.token)}, nothing pushed`, paused: null, pushed: null };
  else done = onPass(x);
  try {
    keep(file, x.kept);
  } catch (error) {
    x.lines.push(`health: ${file} not written (${whyOf(error)})`);
  }
  const row = rowOf(x, { at, sha, verdict, first, done });
  const written = await recordImpl({ deployment_health: [row] }, { env });
  if (!written.ok) x.lines.push('health: the journal row was not written (the warning above says why)');
  return { verdict, line: done.line, lines: [...x.lines, done.line], failed: failed?.name ?? null, paused: done.paused, pushed: done.pushed, row };
}

/** The activation's identity only where its record names this commit. @param {Pass} x @param {{ at: string, sha: string | null, verdict: string, first: Result | null, done: Done }} o */
function rowOf(x, { at, sha, verdict, first, done }) {
  const act = readJson(activationFile(x.c.home, x.deployment));
  const activated = sha && act?.sha === sha ? act : null;
  return { check_id: `${x.deployment ?? 'first'}:${sha ?? 'unknown'}:${at}`, recorded_at: at, deployment: x.deployment, release_version: x.version, release_sha: sha, activated_at: activated?.at ?? null, activation_caller: activated?.caller ?? null, verdict, failed_check: first?.name ?? null, detail: first?.said ?? null, paused: done.paused, pushed: done.pushed, train_issue: Number(readJson(trainLock(x.c.stateDir))?.train) || null };
}

/** The activated release's own notify.sh; its exit 2 is no topic, no channel. @param {string} sys @param {string} wt @param {NodeJS.ProcessEnv} env @param {Run} run @param {string} message */
function notifyVia(sys, wt, env, run, message) {
  const { status } = run('bash', [path.join(sys, 'train/notify.sh')], { cwd: wt, env, timeout: 60_000, input: message });
  return status === 0 ? { pushed: true } : status === 2 ? { pushed: null } : { pushed: false, error: `notify.sh exit ${status}` };
}

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  if (argv.length !== 2 || argv[0] !== '--worktree' || !fs.existsSync(argv[1])) {
    console.error(`usage: ${USAGE}`);
    process.exit(2);
  }
  const wt = path.resolve(argv[1]);
  /** @type {Health | null} */
  let h = null;
  try {
    h = await healthCheck({ wt });
  } catch (error) {
    const why = String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0];
    console.log(`health: unknown, the check stopped (${why})`);
    console.log(JSON.stringify({ verdict: VERDICTS.unknown, line: `health: unknown, the check stopped (${why})`, failed: null, paused: null, pushed: null }));
  }
  if (h) {
    for (const line of h.lines) console.log(line);
    console.log(JSON.stringify({ verdict: h.verdict, line: h.line, failed: h.failed, paused: h.paused, pushed: h.pushed }));
    process.exitCode = h.verdict === VERDICTS.failed ? 1 : 0;
  }
}
