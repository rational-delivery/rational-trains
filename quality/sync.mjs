#!/usr/bin/env node
// A car's GitHub timestamps (and, once merged, its lines) into the journal; idempotent: each event's key is what it is about.
//   node rational-trains/quality/sync.mjs --pr 545 [--pr 547 ...] | --prs 545,547 [--repair]
// --repair (#2863): a merged car's model and effort, read again from the transcripts of the session CLAUDE_CODE_SESSION_ID names (its conductor's then).
// One line per PR on stdout, then a count; exit 1 when any PR was not synced, 2 with none named.
import { parseArgs } from 'node:util';

import { ghJson } from './gh.mjs';
import { need } from './gh/twin-parts.mjs';
import { LATE_COLUMNS, qualityOff, record, recordLate } from './record.mjs';
import { carIssueOf, syncRows } from './reviews.mjs';
import { recordRailgun } from './railgun.mjs';
import { developerRan, sessionUsage, TRANSCRIPT_REPAIR } from './sessions.mjs';
import { carMaxCodeLines } from './pr-size.mjs';
import { goMarks } from '../train/gate-row.mjs';
import { armOf, configuredRoles, defaultsOf } from '../train/settings.mjs';
import { isMain } from '../lib/main.mjs';

const QUERY = `query($owner: String!, $name: String!, $pr: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $pr) {
      number title state url createdAt mergedAt headRefName headRefOid baseRefName
      mergeCommit { oid }
      closingIssuesReferences(first: 20) { nodes { number url createdAt body parent { number body } } }
      commits(first: 100) { nodes { commit { oid committedDate } } }
    }
  }
}`;

const ISSUE_QUERY = `query($owner: String!, $name: String!, $issue: Int!) {
  repository(owner: $owner, name: $name) { issue(number: $issue) { number url createdAt body parent { number body } } }
}`;

// A car shipped as several releases may close its issue by no keyword: its branch `feat/<issue>-`, else the title's trailing `(#issue)`.
export function namedIssue(node) {
  const branch = Number(String(node?.headRefName ?? '').match(/(?:^|\/)(\d+)-/)?.[1]);
  if (branch) return branch;
  const title = Number(String(node?.title ?? '').match(/\(#(\d+)\)\s*$/)?.[1]);
  return title || null;
}

const KEYWORD = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+#([1-9]\d{0,9})\b/gi;

/** #2296: the issues a body names by a closing keyword, which only GraphQL confirms: candidates, never a car. @param {unknown} body */
const closingCandidates = (body) => [...new Set([...String(body ?? '').matchAll(KEYWORD)].map((m) => Number(m[1])))];

/** A REST pull request in QUERY's names; closingIssuesReferences stays unread, REST has none (#2296). @param {any} r */
export const restPrNode = (r) => ({
  number: need(r.number, 'number'),
  title: need(r.title, 'title'),
  state: need(r.merged_at, 'merged_at') ? 'MERGED' : String(need(r.state, 'state')).toUpperCase(),
  url: r.html_url ?? null,
  createdAt: need(r.created_at, 'created_at'),
  mergedAt: r.merged_at,
  headRefName: need(r.head?.ref, 'head.ref'),
  headRefOid: r.head?.sha ?? null,
  baseRefName: r.base?.ref ?? null,
  mergeCommit: r.merged_at ? { oid: need(r.merge_commit_sha, 'merge_commit_sha') } : null,
  closingCandidates: closingCandidates(r.body),
});

const graphqlAnswer = (repository) => JSON.stringify({ data: { repository } });

/** QUERY over REST: the pull request and its first 100 commits. @param {string} base @param {number} pr */
const prTwin = (base, pr) => () => ({
  compound: (call) => {
    const node = restPrNode(JSON.parse(call(['api', `${base}/pulls/${pr}`])));
    const commits = JSON.parse(call(['api', `${base}/pulls/${pr}/commits?per_page=100`]));
    if (!Array.isArray(commits)) return null;
    return graphqlAnswer({ pullRequest: { ...node, commits: { nodes: commits.map((c) => ({ commit: { oid: c.sha, committedDate: need(c.commit?.committer?.date, 'commit.committer.date') } })) } } });
  },
});

/** ISSUE_QUERY over REST, its parent's body read too; null for a pull request's number or an answer without the parent field. @param {string} base @param {number} n */
const issueTwin = (base, n) => () => ({
  compound: (call) => {
    const issue = JSON.parse(call(['api', `${base}/issues/${n}`]));
    if (issue.pull_request || issue.parent_issue_url === undefined) return null;
    const up = Number(/\/issues\/(\d+)$/.exec(String(issue.parent_issue_url ?? ''))?.[1]);
    const parent = up ? JSON.parse(call(['api', `${base}/issues/${up}`])) : null;
    return graphqlAnswer({ issue: { number: issue.number, url: issue.html_url, createdAt: issue.created_at, body: issue.body ?? '', parent: parent && { number: parent.number, body: parent.body ?? '' } } });
  },
});

// filter=all: GitHub's default lists only the latest run per name, and a later preview build would replace the release's live time.
export function fetchCar(pr, { gh = ghJson } = {}) {
  const repo = gh(['repo', 'view', '--json', 'owner,name']);
  const base = `repos/${repo.owner.login}/${repo.name}`;
  const answer = gh(['api', 'graphql', '-f', `query=${QUERY}`, '-F', `owner=${repo.owner.login}`, '-F', `name=${repo.name}`, '-F', `pr=${Number(pr)}`], undefined, { twinOf: prTwin(base, Number(pr)) });
  const node = answer?.data?.repository?.pullRequest;
  if (!node) throw new Error(`no PR #${pr} on GitHub`);
  if (!(node.closingIssuesReferences?.nodes ?? []).length) {
    const named = namedIssue(node);
    if (named) {
// A number that is no issue leaves the car without one; it must not lose the PR's own row and events.
      try {
        const found = gh(['api', 'graphql', '-f', `query=${ISSUE_QUERY}`, '-F', `owner=${repo.owner.login}`, '-F', `name=${repo.name}`, '-F', `issue=${named}`], undefined, { twinOf: issueTwin(base, named) });
        node.namedIssue = found?.data?.repository?.issue ?? null;
      } catch {
        node.namedIssue = null;
      }
    }
  }
  const merge = node.mergeCommit?.oid;
  const checkRuns = merge ? (gh(['api', `repos/${repo.owner.login}/${repo.name}/commits/${merge}/check-runs?per_page=100&filter=all`])?.check_runs ?? []) : [];
  return { node, checkRuns };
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
/** @param {number | string} pr @param {{ gh?: typeof ghJson, recordImpl?: typeof record, source?: string, env?: NodeJS.ProcessEnv, defaultsImpl?: typeof settingsDefaults, ranImpl?: typeof developerRan, sessionsImpl?: typeof sessionUsage, repair?: boolean, warn?: (line: string) => void, railgunImpl?: typeof recordRailgun, capImpl?: typeof carMaxCodeLines }} [opts] */
export async function syncPr(pr, { gh, recordImpl = record, source = 'sync', env = process.env, defaultsImpl = settingsDefaults, ranImpl = developerRan, sessionsImpl = sessionUsage, repair = false, warn = (line) => process.stderr.write(`== quality data: PR #${pr}: ${line}\n`), railgunImpl = recordRailgun, capImpl = carMaxCodeLines } = {}) {
  try {
    const { node, checkRuns } = fetchCar(pr, { gh });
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
