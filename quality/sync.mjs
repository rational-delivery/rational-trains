#!/usr/bin/env node
// A car's GitHub timestamps (and, once merged, its lines) into the journal; idempotent: each event's key is what it is about.
//   node rational-trains/quality/sync.mjs --pr 545 [--pr 547 ...] | --prs 545,547 [--repair]
// --repair (#2863): a merged car's model and effort, read again from the transcripts of the session CLAUDE_CODE_SESSION_ID names (its conductor's then).
// One line per PR on stdout, then a count; exit 1 when any PR was not synced, 2 with none named.
import { parseArgs } from 'node:util';

import { portsOn } from './host.mjs';
import { valueOf } from '../lib/code-host/hosts.mjs';
import { LATE_COLUMNS, qualityOff, record, recordLate } from './record.mjs';
import { carIssueOf, syncRows } from './reviews.mjs';
import { recordRailgun } from './railgun.mjs';
import { developerRan, sessionUsage, TRANSCRIPT_REPAIR } from './sessions.mjs';
import { carMaxCodeLines } from './pr-size.mjs';
import { goMarks } from '../train/gate-row.mjs';
import { armOf, configuredRoles, defaultsOf } from '../train/settings.mjs';
import { isMain } from '../lib/main.mjs';

// A car shipped as several releases may close its issue by no keyword: its branch `feat/<issue>-`, else the title's trailing `(#issue)`.
export function namedIssue(node) {
  const branch = Number(String(node?.headRefName ?? '').match(/(?:^|\/)(\d+)-/)?.[1]);
  if (branch) return branch;
  const title = Number(String(node?.title ?? '').match(/\(#(\d+)\)\s*$/)?.[1]);
  return title || null;
}

/** @param {import('../lib/code-host/port.mjs').CarIssue} i */
const issueNode = ({ train, ...issue }) => ({ ...issue, parent: train });

/** The port's pull request as syncRows reads one; `closingCandidates` alone where its closing links were not read (#2296). @param {import('../lib/code-host/port.mjs').CarPr} p @returns {any} */
const prNode = (p) => ({
  ...{ number: p.number, title: p.title, state: p.state, url: p.url, createdAt: p.createdAt, mergedAt: p.mergedAt },
  ...{ headRefName: p.branch, headRefOid: p.head, baseRefName: p.base, mergeCommit: p.mergeCommit ? { oid: p.mergeCommit } : null },
  ...(p.closes.issues ? { closingIssuesReferences: { nodes: p.closes.issues.map(issueNode) } } : { closingCandidates: p.closes.named }),
  commits: { nodes: p.commits.map((c) => ({ commit: { oid: c.sha, committedDate: c.committedAt } })) },
});

/** What the apps said of a commit, a deployment's runs among them, as firstLive reads a check run. @param {string} sha @param {{ gh?: import('./host.mjs').Gh, ports?: import('../lib/code-host/hosts.mjs').Ports }} [o] */
export const appRunsAt = (sha, { gh, ports = portsOn(gh) } = {}) =>
  valueOf(ports.ci.appRuns(sha)).map((r) => ({ id: r.id, app: { slug: r.app }, name: r.name, status: r.done ? 'completed' : 'in_progress', conclusion: r.conclusion, started_at: r.startedAt, completed_at: r.completedAt, details_url: r.url }));

/** @param {number | string} pr @param {{ gh?: import('./host.mjs').Gh, ports?: import('../lib/code-host/hosts.mjs').Ports }} [o] */
export function fetchCar(pr, { gh, ports = portsOn(gh) } = {}) {
  const found = valueOf(ports.codeHost.carPr(Number(pr)));
  if (!found) throw new Error(`no PR #${pr} on GitHub`);
  const node = prNode(found);
  const named = found.closes.issues?.length ? null : namedIssue(node);
  if (named) {
    // A number that is no issue leaves the car without one; it must not lose the PR's own row and events.
    try {
      const issue = valueOf(ports.tracker.carIssue(named));
      node.namedIssue = issue && issueNode(issue);
    } catch {
      node.namedIssue = null;
    }
  }
  return { node, checkRuns: found.mergeCommit ? appRunsAt(found.mergeCommit, { ports }) : [] };
}

// null when unreadable: the columns then say only what a line set, never a guess.
function settingsDefaults({ rolesImpl = configuredRoles } = {}) {
  try {
    return defaultsOf(rolesImpl());
  } catch {
    return null;
  }
}

// A refused RT_CAR_MAX_CODE_LINES costs the stamp, never the row.
export function capOf(capImpl = carMaxCodeLines, warn = (line) => process.stderr.write(`${line}\n`)) {
  try {
    return capImpl();
  } catch (error) {
    warn(`== quality data: RT_CAR_MAX_CODE_LINES not read (${String(error?.message ?? error).split('\n')[0]}): the row goes without its cap`);
    return null;
  }
}

export const LATE_CAR_COLUMNS = LATE_COLUMNS.cars;

/** #1739 §6: a fix car's arm by the marks its GO journalled (gate-row.mjs), never its issue's later lines; null when they cannot be read. */
export async function withGoArm(car, { goImpl = goMarks, env = process.env } = {}) {
  if (qualityOff(env) || car.set_bug_fix !== true || !car.car_issue) return car;
  try {
    return { ...car, set_locked_test: armOf(car.car_issue, { bugFix: true }, await goImpl(car.car_issue, car.train_issue)) };
  } catch {
    return { ...car, set_locked_test: null };
  }
}

export const recordCar = (car, events, { recordImpl = record, warn = (line) => process.stderr.write(`== quality data: ${line}\n`) } = {}) =>
  recordLate({ cars: [car], car_events: events }, { what: `PR #${car.pr}'s row`, recordImpl, warn });

/** A REST read names its candidates; one that names no car writes nothing, since its row would replace the car's (#2296). @param {number | string} pr @param {any} node */
function restRead(pr, node) {
  const named = node.closingCandidates;
  if (!named) return;
  process.stderr.write(`== quality data: PR #${pr} read over REST: its closing references unread${named.length ? `, ${named.map((n) => `#${n}`).join(' ')} candidates only` : ''}\n`);
  if (!carIssueOf(node)) throw new Error('read over REST, its car unread: only GraphQL\'s closing references would name it');
}

const firstLine = (error) => String(error?.message ?? error).split('\n')[0].slice(0, 200);

/** #2863: why a car's row has no session, one line; null where another session here ran it, or its developer was Codex. */
async function noSession(car, sessionsImpl) {
  if (!car.car_issue || car.set_developer_executor === 'codex') return null;
  try {
    return (await sessionsImpl()).has(car.car_issue) ? null : `#${car.car_issue}'s session is under no Claude account of this machine: no session cost, model or effort`;
  } catch (error) {
    return `#${car.car_issue}'s session not looked for (${firstLine(error)})`;
  }
}

async function sayMissing(car, { unread, sessionsImpl, warn }) {
  const why = unread ?? (await noSession(car, sessionsImpl));
  if (why) warn(why);
}

/** What the car's developer ran at, or why it could not be read, never a guess; a repair with nothing read throws. */
function developerOf(issue, { env, ranImpl, repair }) {
  let ran = null;
  let unread = null;
  try {
    ran = ranImpl({ env, car: issue });
  } catch (error) {
    unread = `#${issue}'s model and effort not read (${firstLine(error)})`;
  }
  if (repair && !ran?.developerModel && !ran?.effortTurns) throw new Error(unread ?? `nothing to repair from: no transcript of #${issue} under session ${env.CLAUDE_CODE_SESSION_ID ?? '(CLAUDE_CODE_SESSION_ID unset)'}`);
  return { ran, unread };
}

/** The PR's rows. A repair's say nothing of the settings, whose defaults may have changed since the car. */
async function rowsOf(node, checkRuns, { source, env, defaultsImpl, ranImpl, sessionsImpl, repair, warn, capImpl }) {
  const { ran, unread } = developerOf(carIssueOf(node)?.number ?? null, { env, ranImpl, repair });
  const { car: row, events } = syncRows(node, checkRuns, { source, defaults: repair ? null : await defaultsImpl(), ran, maxCodeLines: node.mergedAt ? null : capOf(capImpl) });
  const car = await withGoArm({ ...row, ...(repair && { source: TRANSCRIPT_REPAIR }) }, { env });
  if (!ran) await sayMissing(car, { unread, sessionsImpl, warn });
  return { car, events };
}

// Never throws. Outside the developer's session the developer columns are null and cars_latest keeps an earlier row's.
/** @param {number | string} pr @param {{ gh?: import('./host.mjs').Gh, ports?: import('../lib/code-host/hosts.mjs').Ports, recordImpl?: typeof record, source?: string, env?: NodeJS.ProcessEnv, defaultsImpl?: typeof settingsDefaults, ranImpl?: typeof developerRan, sessionsImpl?: typeof sessionUsage, repair?: boolean, warn?: (line: string) => void, railgunImpl?: typeof recordRailgun, capImpl?: typeof carMaxCodeLines }} [opts] */
export async function syncPr(pr, { gh, ports, recordImpl = record, source = 'sync', env = process.env, defaultsImpl = settingsDefaults, ranImpl = developerRan, sessionsImpl = sessionUsage, repair = false, warn = (line) => process.stderr.write(`== quality data: PR #${pr}: ${line}\n`), railgunImpl = recordRailgun, capImpl = carMaxCodeLines } = {}) {
  try {
    const { node, checkRuns } = fetchCar(pr, { gh, ports });
    restRead(pr, node);
    const { car, events } = await rowsOf(node, checkRuns, { source, env, defaultsImpl, ranImpl, sessionsImpl, repair, warn, capImpl });
    const result = await recordCar(car, events, { recordImpl });
    const lines = await railgunImpl(node, { carIssue: car.car_issue, gh, recordImpl, env, source });
    return { ...result, pr: Number(pr), events: events.length, car, lines };
  } catch (error) {
// gh's own error line when it has one: a failed call's message repeats the whole GraphQL query.
    const message = String(String(error?.stderr ?? '').trim() || error?.message || error).replace(/\s+/g, ' ').trim().slice(0, 300);
    process.stderr.write(`== quality data: PR #${pr} not synced (${message}); nothing else is affected\n`);
    return { ok: false, pr: Number(pr), error: message };
  }
}

// Bounds the awaits, not gh (synchronous: the timer fires only between calls). A timed-out PR may finish in the background: writes are idempotent.
const PR_BUDGET_MS = 10 * 60_000;

export function withinBudget(work, ms, pr, { setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimer(() => resolve({ ok: false, pr: Number(pr), error: `did not finish within ${Math.round(ms / 1000)} s` }), ms);
  });
  return Promise.race([Promise.resolve(work), late]).finally(() => clearTimer(timer));
}

// Car row written but lines not is not synced: the close-out would read a half-written car as done.
export function syncLine(r) {
  const what = `car row and ${r?.events} events`;
  const why = (error) => String(error ?? 'no reason given').replace(/\s+/g, ' ').trim();
  if (!r?.ok) return { ok: false, line: `!! PR #${r?.pr}: not synced (${why(r?.error)})` };
  if (r.lines?.ok === false) return { ok: false, line: `!! PR #${r.pr}: ${what} written, its lines not (${why(r.lines.error)})` };
  if (r.skipped) return { ok: true, line: `== PR #${r.pr}: ${what} read, nothing written (RT_QUALITY_OFF=1)` };
  return { ok: true, line: `== PR #${r.pr}: ${what} written${r.lines?.written && Object.keys(r.lines.written).length ? ', and its lines' : ''}` };
}

// Its last line says how many were not synced, for a caller that pipes through `tail`.
export async function runSync(argv = process.argv.slice(2), { syncImpl = syncPr, budgetMs = PR_BUDGET_MS, out = (s) => process.stdout.write(s), err = (s) => process.stderr.write(s) } = {}) {
  const { values: a } = parseArgs({ args: argv, options: { pr: { type: 'string', multiple: true, default: [] }, prs: { type: 'string' }, repair: { type: 'boolean', default: false } } });
  const named = [...a.pr, ...(a.prs ?? '').split(',')].map((n) => String(n).trim()).filter(Boolean);
  const bad = named.filter((n) => !/^[1-9]\d*$/.test(n));
  const prs = named.map(Number);
  if (!prs.length || bad.length) {
    err(`${bad.length ? `sync.mjs: not a PR number: ${bad.join(', ')}\n` : ''}usage: sync.mjs --pr N [--pr M ...] | --prs N,M [--repair]\n`);
    return 2;
  }
  let failed = 0;
  for (const pr of prs) {
    const said = syncLine(await withinBudget(syncImpl(pr, { repair: a.repair }), budgetMs, pr));
    if (!said.ok) failed += 1;
    out(`${said.line}\n`);
  }
  out(failed ? `sync.mjs: ${failed} of ${prs.length} PRs not synced (exit 1)\n` : `sync.mjs: ${prs.length} of ${prs.length} PRs synced\n`);
  return failed ? 1 : 0;
}

// No top-level await: a run that ends with the work still pending says so and fails, instead of node exiting 0 or 13 in silence.
if (isMain(import.meta.url)) {
  let done = false;
  process.on('exit', (code) => {
    if (done || code !== 0) return;
    process.stderr.write('sync.mjs: stopped before it finished: a promise never settled (exit 1)\n');
    process.exitCode = 1;
  });
// Code set, not forced: process.exit() can cut off what a full stdout pipe still holds; only a timed-out PR is cut after 5 s.
  const end = (code) => {
    done = true;
    process.exitCode = code;
    setTimeout(() => process.exit(code), 5_000).unref();
  };
  runSync().then(end, (error) => {
    process.stderr.write(`sync.mjs: ${error?.message ?? error} (exit 1)\n`);
    end(1);
  });
}
