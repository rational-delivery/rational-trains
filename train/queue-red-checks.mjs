// @ts-check
// A train's release PR merges into main over no red check (#2155): every check on the merge candidate, read through the
// CI port and not only the CI that RT_TEST_SOURCE names, holds the merge while it failed, was not run or has not
// settled, unless the owner's `**Allowed red:** <check name>: <why>` line on the train issue names it.
import { setTimeout as delay } from 'node:timers/promises';

import { current, MINUTES } from '../ci/ci-status.mjs';
import { isOf } from '../lib/code-host/port.mjs';
import { ownLogin } from '../lib/code-host/words.mjs';
import { ownersNow, refusedAuthor } from './plan-digest.mjs';
import { goEdit } from './signal.mjs';

const POLL_MS = 30_000;
const GREEN = new Set(['skipped', 'neutral']);
const PASSED = new Set(['success', ...GREEN]);
const RULE = '`**Allowed red:** <check name>: <why>`';

/** @typedef {import('../ci/ci-status.mjs').HostCheck} HostCheck */
/** @typedef {import('../lib/code-host/port.mjs').Ci} Ci */
/** @typedef {import('../lib/code-host/port.mjs').Registration} Registration */
/** `refused`: why the line is no owner's (#2963). @typedef {{ name: string, why: string, refused?: string }} Allowance */
/** `own`: the factory's own account, null for none. @typedef {{ tracker?: import('../lib/code-host/port.mjs').IssueTracker, owners?: string[] | null, own?: string | null }} Writers */
/** @typedef {{ now?: () => number, sleep?: (ms: number) => Promise<unknown>, pollMs?: number }} Clock */
/** @typedef {'green' | 'red' | 'not run' | 'pending'} Outcome */
/** @typedef {{ checks: HostCheck[] | null, checksWhy: string, registration: Registration | null, registrationWhy: string }} Reading */

const said = (/** @type {unknown} */ error) => String(error instanceof Error ? error.message : error).split('\n')[0].slice(0, 200);
const short = (/** @type {string} */ sha) => sha.slice(0, 12);

/**
 * The owner's lines on the train issue, one check each, its name exactly as the code host reports it (a matrix job's
 * `macos (24)`, its workflow's only for a run that reported no check, #2359); a line with no name is kept with an empty one,
 * to be said and ignored.
 * @param {string} body @returns {Allowance[]}
 */
export function allowancesOf(body) {
  const text = String(body ?? '').replace(/<!--[\s\S]*?-->/g, '');
  return [...text.matchAll(/^[ \t]*\*\*Allowed red:\*\*[ \t]*(.*)$/gm)].map(([, rest]) => {
    const at = rest.indexOf(': ');
    return at > 0 ? { name: rest.slice(0, at).trim().replace(/^`(.+)`$/, '$1'), why: rest.slice(at + 2).trim() } : { name: '', why: rest.trim() };
  });
}

/**
 * #2963: who wrote each line, from the body's revisions as the go's author is found: the edit before it was read and lacks the
 * line. Only an owner's counts. With no account of the factory's own nobody is asked, since the record could not tell.
 * @param {Allowance[]} lines @param {number} train @param {Writers} o @returns {Allowance[]}
 */
function writtenBy(lines, train, { tracker, owners = ownersNow(), own = ownLogin() }) {
  if (own == null) return lines;
  const refusal = (/** @type {Allowance} */ a) => {
    const given = (/** @type {string} */ body) => allowancesOf(body).some((b) => b.name === a.name && b.why === a.why);
    const { edit, before, unread: why } = goEdit(train, { tracker, given, named: () => null });
    if (edit && before != null) return refusedAuthor(edit.by, owners, 'written');
    return `the edit that wrote it was not found${why ? ` (${why})` : ''}`;
  };
  return lines.map((a) => ({ ...a, refused: (a.name && refusal(a)) || undefined }));
}

/** Skipped and neutral pass; a cancelled run was not run. @param {HostCheck} c @returns {Outcome} */
const outcomeOf = (c) => (c.state === 'passed' || GREEN.has(c.conclusion) ? 'green' : c.state === 'not run' ? 'not run' : c.state === 'failed' ? 'red' : 'pending');

/** @param {HostCheck} c */
const urlOf = (c) => (c.url ? ` (${c.url})` : '');

/** @param {import('../lib/code-host/port.mjs').Result<unknown>} r */
const whyNot = (r) => (r.ok ? '' : /** @type {import('../lib/code-host/port.mjs').Refusal} */ (r).reason);

/** The registration first: a run it reads as done has every check in the read after it. @param {Ci} ci @param {number} pr @param {string} sha @returns {Reading} */
function readAt(ci, pr, sha) {
  const registration = ci.registration(pr, sha);
  const checks = ci.checks(sha);
  return {
    checks: checks.ok ? current(checks.value.filter((c) => c.sha === sha)) : null,
    checksWhy: whyNot(checks),
    registration: registration.ok ? registration.value : null,
    registrationWhy: whyNot(registration),
  };
}

/** @typedef {{ now: string, end: string, allowedRun?: string }} Wait `now` said while waiting, `end` once the wait is over; `allowedRun` a run whose every check so far the owner's lines name */

/** @param {string} what @param {string} why @param {number} minutes @returns {Wait} */
const unread = (what, why, minutes) => ({ now: `${what} cannot be read (${why})`, end: `${what} could not be read in ${minutes} min (${why})` });

/** @param {Reading} r @param {number} minutes @returns {Wait[]} */
function readWaits(r, minutes) {
  const waits = r.checks ? [] : [unread('the checks', r.checksWhy, minutes)];
  if (!r.registration) waits.push(unread('their registration', r.registrationWhy, minutes));
  else if (['incomplete', 'unknown'].includes(r.registration.state)) waits.push({ now: r.registration.reason, end: `after ${minutes} min, ${r.registration.reason}` });
  return waits;
}

/** @param {HostCheck} c @param {number} minutes @returns {Wait} */
function pendingWait(c, minutes) {
  const end = c.noRunner ? `${c.name} not run: ${c.noRunner}` : `${c.name} still ${c.conclusion} after ${minutes} min`;
  return { now: `${c.name} ${c.conclusion}`, end: `${end}${urlOf(c)}` };
}

/**
 * A run not finished may start more jobs, unless a job of its own that no line allows is still running and is waited for
 * itself: an allowed job never stands for the jobs after it.
 * @param {Reading} r @param {Set<string>} names @param {number} minutes @returns {Wait[]}
 */
function startingWaits(r, names, minutes) {
  const checks = r.checks ?? [];
  const running = checks.filter((c) => !names.has(c.name) && outcomeOf(c) === 'pending');
  return (r.registration?.producers ?? []).filter((p) => !p.done && !running.some((c) => isOf(c, p))).map((p) => {
    const own = checks.filter((c) => isOf(c, p));
    const allowedRun = own.length && own.every((c) => names.has(c.name)) ? { allowedRun: p.name } : {};
    return { now: `${p.name} is still starting its jobs`, end: `${p.name} still starting its jobs after ${minutes} min`, ...allowedRun };
  });
}

/** @typedef {{ name: string, word: string, conclusion: string }} Jobless a finished run with no check of its attempt */

/** Finished unsuccessful runs whose attempt reported no check, judged by their workflow's name (#2359). @param {Reading} r @returns {Jobless[]} */
function joblessRuns(r) {
  const checks = r.checks;
  if (!checks) return [];
  const reported = (/** @type {import('../lib/code-host/port.mjs').Producer} */ p) => checks.some((c) => isOf(c, p) && (p.attempt === undefined || c.attempt === p.attempt));
  return (r.registration?.producers ?? [])
    .filter((p) => p.done && typeof p.conclusion === 'string' && !PASSED.has(p.conclusion) && !reported(p))
    .map((p) => ({ name: p.name, word: p.conclusion === 'cancelled' ? 'not run' : 'red', conclusion: String(p.conclusion) }));
}

/** @type {Readonly<Record<Outcome, string>>} */
const WORD = Object.freeze({ green: 'green', red: 'red', 'not run': 'not run', pending: 'not settled' });

/** @param {Allowance} a @param {HostCheck[]} checks */
const ignoredWord = (a, checks) => (!a.name ? '' : checks.some((c) => c.name === a.name) ? 'is green' : 'names no check');

/**
 * One reading against the owner's lines: what holds now, what has not settled, what the lines let through and which
 * lines name no check that needs them.
 * @param {Reading} r @param {Allowance[]} allowed @param {number} minutes
 */
function judge(r, allowed, minutes) {
  const names = new Set(allowed.map((a) => a.name).filter(Boolean));
  const checks = r.checks ?? [];
  const theirs = checks.filter((c) => !names.has(c.name));
  const jobless = joblessRuns(r);
  const holds = [
    ...theirs.filter((c) => ['red', 'not run'].includes(outcomeOf(c))).map((c) => `${c.name} ${outcomeOf(c) === 'red' ? 'failed' : 'not run'}: ${c.conclusion}${urlOf(c)}`),
    ...jobless.filter((j) => !names.has(j.name)).map((j) => `${j.name} ${j.word === 'red' ? 'failed' : 'not run'} with no job: ${j.conclusion}`),
  ];
  const waits = [...readWaits(r, minutes), ...theirs.filter((c) => outcomeOf(c) === 'pending').map((c) => pendingWait(c, minutes)), ...startingWaits(r, names, minutes)];
  /** @type {{ name: string, word: string, jobless?: string }[]} */
  const named = [
    ...jobless.filter((j) => names.has(j.name)).map((j) => ({ name: j.name, word: j.word, jobless: j.conclusion })),
    ...checks.filter((c) => names.has(c.name) && outcomeOf(c) !== 'green').map((c) => ({ name: c.name, word: c.noRunner ? 'not run' : WORD[outcomeOf(c)] })),
  ];
  const through = [...new Map(named.map((t) => [t.name, t])).values()];
  const ignored = allowed.filter((a) => !through.some((t) => t.name === a.name)).map((a) => ({ ...a, word: ignoredWord(a, checks) }));
  return { holds, waits, through, ignored };
}

/** @param {{ v: ReturnType<typeof judge>, over: boolean, head: string, train: number, refused: Allowance[] }} o */
function holdError({ v, over, head, train, refused }) {
  const unsettled = over ? v.waits.map((w) => w.end) : v.waits.map((w) => w.now);
  const tail = !over && unsettled.length ? [`not settled yet: ${unsettled.join(', ')}`] : unsettled;
  return new Error(`the checks on the merge candidate ${short(head)} hold its merge into main: ${[...v.holds, ...tail].join('; ')}. ${refused.map((a) => `The line for ${a.name} is ignored, ${a.refused}. `).join('')}Only the owner's ${RULE} line on train #${train} lets one through (#2155)`);
}

/**
 * Reads the candidate's checks until one not allowed fails or was not run, every one has registered and settled, or
 * `minutes` pass; a dry run reads once. Throws the hold, naming each check, its URL and the commit; returns what the
 * owner's lines let through, for the release comment.
 * @param {{ pr: number, train: number, head: string, ci: Ci, readBody: (train: number) => string, log: (line: string) => void, dryRun?: boolean, minutes?: number, clock?: Clock } & Writers} o
 * @returns {Promise<string[]>}
 */
export async function checkRedChecks({ pr, train, head, ci, readBody, log, dryRun = false, minutes = MINUTES, clock = {}, ...writers }) {
  const { now = Date.now, sleep = delay, pollMs = POLL_MS } = clock;
  /** @type {Allowance[]} */
  let lines;
  try {
    lines = writtenBy(allowancesOf(readBody(train)), train, writers);
  } catch (error) {
    throw new Error(`the checks on the merge candidate ${short(head)}: train #${train}'s **Allowed red:** lines could not be read (${said(error)}); nothing was released`);
  }
  const [allowed, refused] = [lines.filter((a) => !a.refused), lines.filter((a) => a.refused)];
  for (const a of refused) log(`== Allowed red: the line for ${a.name} is ignored, ${a.refused}`);
  const until = now() + (dryRun ? 0 : minutes * 60_000);
  for (let told = false; ; told = true) {
    const v = judge(readAt(ci, pr, head), allowed, minutes);
    const over = now() >= until && !dryRun;
    const blocking = over ? v.waits.filter((w) => !w.allowedRun) : v.waits;
    if (v.holds.length || (over && blocking.length)) throw holdError({ v: { ...v, waits: blocking }, over, head, train, refused });
    if (!v.waits.length || over || dryRun) return letThrough({ v, over, allowed, head, dryRun, minutes, log });
    if (!told) log(`== waiting up to ${minutes} min for the checks on ${short(head)} to register and settle: ${v.waits.map((w) => w.now).join('; ')}`);
    await sleep(Math.min(pollMs, until - now()));
  }
}

/** @param {{ v: ReturnType<typeof judge>, over: boolean, allowed: Allowance[], head: string, dryRun: boolean, minutes: number, log: (line: string) => void }} o */
function letThrough({ v, over, allowed, head, dryRun, minutes, log }) {
  const whyOf = (/** @type {string} */ name) => allowed.find((a) => a.name === name)?.why ?? '';
  const runs = over ? v.waits.flatMap((w) => (w.allowedRun ? [w.allowedRun] : [])) : [];
  for (const t of v.through) log(`== Allowed red: ${t.jobless ? `the workflow ${t.name} is ${t.word} with no job (${t.jobless})` : `${t.name} is ${t.word}`} on ${short(head)}, and the owner's line lets it through: ${whyOf(t.name)}`);
  for (const run of runs) log(`== Allowed red: the run ${run} has not finished in ${minutes} min, and the owner's lines name every check it registered: it goes through`);
  // nosemgrep: javascript.lang.security.html-in-template-string -- the queue's log line, never HTML: <check name> and <why> are the line's shape as the owner writes it
  for (const a of v.ignored) log(a.name ? `== Allowed red: ${a.name} ${a.word} on ${short(head)}: its line is ignored` : `== Allowed red: a line with no "<check name>: <why>" is ignored: ${a.why}`);
  if (dryRun && v.waits.length) log(`== a dry run reads the checks once: the queue waits up to ${minutes} min for ${v.waits.map((w) => w.now).join('; ')}`);
  else log(`== the checks on ${short(head)}: none failed, unrun or unsettled${v.through.length || runs.length ? ' but those the owner let through' : ''}`);
  return [...v.through.map((t) => `${t.name} ${t.word}`), ...runs.map((run) => `${run} not finished`)];
}
