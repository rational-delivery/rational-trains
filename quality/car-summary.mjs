#!/usr/bin/env node
// A car's summary on its issue, one comment edited in place; never throws: a failure warns and posts nothing.
//   node rational-trains/quality/car-summary.mjs --pr 549 [--pr M ...] [--post]
import { parseArgs } from 'node:util';

import { gcloudToken, ofRepo, query, readToken } from './journal.mjs';
import { ghText as ghRetry } from './gh.mjs';
import { carRideEvents } from './train-status.mjs';
import { renderCarSummary, SUMMARY_MARK } from './summary.mjs';
import { isTrainReview } from './train-reviews.mjs';
import { isMain } from '../lib/main.mjs';
import { bqIso, bqMs } from '../lib/time.mjs';

const Q = '`{{project}}.{{dataset}}';
// This deployment's rows only: a PR or issue number is its repository's.
const MINE = ofRepo();
const gh = (args, input) => ghRetry(args, input);

// Rows this process wrote, by PR: a row streamed seconds before may not be served yet, so the newer of it and the store's is read.
const written = new Map();

export function rememberCostRows(rows, into = written) {
  for (const r of rows ?? []) if (Number.isInteger(Number(r?.pr)) && r?.recorded_at) into.set(Number(r.pr), r);
}

export function carCosts(stored, issue, { fresh = written } = {}) {
  const byPr = new Map((stored ?? []).map((r) => [Number(r.pr), r]));
  const at = (r) => bqMs(r?.recorded_at) ?? -Infinity;
  for (const [pr, r] of fresh) {
    if (Number(r.car_issue) !== Number(issue)) continue;
    const was = byPr.get(pr);
    if (!was || at(r) >= at(was)) byPr.set(pr, r);
  }
  const rows = [...byPr.values()];
  if (!rows.length) return null;
  const known = (k) => rows.map((r) => r[k]).filter((v) => v != null && v !== '').map(Number);
  const total = (k) => (known(k).length ? Math.round(known(k).reduce((s, v) => s + v, 0) * 1000) / 1000 : null);
  return {
    api_price_usd: total('api_price_usd'),
    api_unknown: rows.length - known('api_price_usd').length,
    session_cost_usd: total('session_cost_usd'),
    session_unknown: rows.length - known('session_cost_usd').length,
    human_hours: total('human_hours'),
  };
}

const railgunOf = (select, where) => `${select} FROM${Q}.v_railgun\` WHERE ${where} AND ${MINE}`;
export const railgunSql = (where) => ({ bigquery: railgunOf('SELECT * EXCEPT (prs)', where), sqlite: railgunOf('SELECT *', where) });
const withoutPrs = ({ prs: _prs, ...row }) => row;

/** A writer of what it reads takes `from: 'write'` (#1339). @param {number | string} pr @param {{ token?: string, queryImpl?: typeof query } & import('./journal.mjs').From} [opts] */
export async function readCar(pr, { token, queryImpl = query, from = 'read' } = {}) {
  const n = Number(pr);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`not a PR number: ${pr}`);
  const run = (sql) => queryImpl(sql, { token, from });
  const [car] = await run(`SELECT * FROM ${Q}.cars_latest\` WHERE pr = ${n} AND ${MINE}`);
  if (!car) throw new Error(`PR #${n} has no car row yet (sync.mjs --pr ${n})`);
// changed_read and changed_files tell a review that read no changed file from one of a change with no file to read.
  const [reviews, findings, tests, events, filed, costs, railgun] = await Promise.all([
    run(`SELECT pr, round, head, reviewer, model, effort, gate, changed_read, changed_files, kept, verified_real, verified_false, seconds, cost_usd, billing, source, late FROM ${Q}.review_runs_latest\` WHERE pr = ${n} AND ${MINE} ORDER BY round, reviewer`),
// A train-level review's findings (no round) are its train's.
    run(`SELECT round, finding_id, reviewer, severity, title, place, verdict, note FROM ${Q}.findings_latest\` WHERE pr = ${n} AND round IS NOT NULL AND ${MINE} ORDER BY round, finding_id`),
    run(`SELECT run_id, build_id, \`commit\`, started_at, verdict, tests_total, tests_passed, tests_skipped, wall_seconds, run_seconds, cost_usd, report_url, log_url FROM ${Q}.test_runs_cars\` WHERE car_pr = ${n} AND NOT IFNULL(coverage_build, FALSE) AND NOT IFNULL(dirty, FALSE) AND ${MINE} ORDER BY started_at`),
// Strict: an unreadable ride fails the read, so neither the summary nor the board fields are rewritten without it.
    carRideEvents(n, { branch: car.branch, token, queryImpl, strict: true, from }),
// The issue's filing (its lead time starts there) and its Status moves, which are the car's, not a PR's.
    car.car_issue == null ? [] : run(`SELECT event_id, stage, ts, detail FROM ${Q}.car_events_latest\` WHERE detail = '#${Number(car.car_issue)}' AND ((pr = ${n} AND stage = 'issue_opened') OR stage IN ('status_in_progress', 'status_ready', 'status_done')) AND ${MINE}`),
    car.car_issue == null ? [] : run(`SELECT pr, recorded_at, api_price_usd, session_cost_usd, human_hours FROM ${Q}.car_costs_latest\` WHERE car_issue = ${Number(car.car_issue)} AND ${MINE}`),
// Soft: a failed read is "not measured", never a summary lost. Every column, so one a later car adds is read once the view has it.
    Promise.resolve().then(() => run(railgunSql(car.car_issue == null ? `first_pr = ${n} AND car_issue IS NULL` : `car_issue = ${Number(car.car_issue)}`))).then(
      (rows) => (Array.isArray(rows) && rows[0] ? withoutPrs(rows[0]) : null),
      () => null,
    ),
  ]);
// The car's own rounds only: a close-out run has no round and would sort first as "round 0".
  const rounds = [...new Map(reviews.filter((r) => !isTrainReview(r)).map((r) => [r.round, { head: r.head }])).entries()].sort((a, b) => Number(a[0]) - Number(b[0])).map(([, r]) => r);
  return {
    car: /** @type {import('./journal.mjs').Row} */ ({ ...car, pr: n, car_issue: car.car_issue == null ? null : Number(car.car_issue), train_issue: car.train_issue == null ? null : Number(car.train_issue), opened_at: bqIso(car.opened_at), merged_at: bqIso(car.merged_at) }),
    reviews,
    findings,
    tests: tests.map((t) => ({ ...t, started_at: bqIso(t.started_at) })),
    events: [...events, ...filed.map((e) => ({ ...e, ts: bqIso(e.ts) }))],
    rounds,
    costs: car.car_issue == null ? null : carCosts(costs, car.car_issue),
    railgun,
  };
}

export function mySummary(issue) {
  const me = gh(['api', 'user', '--jq', '.login']);
  const lines = gh(['api', '--paginate', `repos/{owner}/{repo}/issues/${issue}/comments?per_page=100`, '--jq', '.[] | {id, body, login: .user.login}']);
  return lines.split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((c) => c.login === me && c.body?.startsWith(SUMMARY_MARK)) ?? null;
}

/** A release's writer reads the rows it just wrote with `from: 'write'` (#1445). @param {number | string} pr @param {{ post?: boolean, token?: string, queryImpl?: typeof query, now?: string, readCarImpl?: typeof readCar } & import('./journal.mjs').From} [opts] */
export async function carSummary(pr, { post = false, token, queryImpl, now, readCarImpl = readCar, from = 'read' } = {}) {
  try {
    const auth = token ?? (from === 'write' ? gcloudToken() : readToken());
    const data = await readCarImpl(pr, { token: auth, queryImpl, from });
    const issue = data.car.car_issue;
// One comment per car issue: a car of several PRs shows each, oldest first.
    const others = issue == null ? [] : await (queryImpl ?? query)(`SELECT pr FROM ${Q}.cars_latest\` WHERE car_issue = ${Number(issue)} AND pr != ${Number(pr)} AND ${MINE}`, { token: auth, from });
    const all = [data, ...(await Promise.all(others.map((o) => readCarImpl(Number(o.pr), { token: auth, queryImpl, from }))))].sort((a, b) => (Date.parse(a.car.opened_at ?? '') || 0) - (Date.parse(b.car.opened_at ?? '') || 0));
    const body = all.map((d, i) => {
// The speed is the car's, not a PR's: said once, in the first section.
      const section = renderCarSummary({ ...d, railgun: i === 0 ? data.railgun : undefined, updated: now });
      return i === 0 ? section : section.replace(SUMMARY_MARK, '').trimStart();
    }).join('\n\n---\n\n');
    if (post) {
      if (!issue) throw new Error(`PR #${pr} closes no issue: nowhere to post the summary`);
      const mine = mySummary(issue);
      if (mine) gh(['api', '-X', 'PATCH', `repos/{owner}/{repo}/issues/comments/${mine.id}`, '-f', `body=${body}`]);
      else gh(['issue', 'comment', String(issue), '--body-file', '-'], body);
    }
    return { ok: true, body, issue };
  } catch (error) {
    const reason = String(error?.message ?? error).split('\n')[0].slice(0, 200);
    process.stderr.write(`== car summary: PR #${pr} not ${post ? 'posted' : 'built'} (${reason}); nothing else is affected\n`);
    return { ok: false, error: reason };
  }
}

if (isMain(import.meta.url)) {
  const { values: a } = parseArgs({ options: { pr: { type: 'string', multiple: true, default: [] }, post: { type: 'boolean', default: false } } });
  if (!a.pr.length) {
    process.stderr.write('usage: car-summary.mjs --pr N [--pr M ...] [--post]\n');
    process.exit(2);
  }
  for (const pr of a.pr) {
    const r = await carSummary(Number(pr), { post: a.post });
    if (r.ok) process.stdout.write(a.post ? `== PR #${pr}: summary on #${r.issue}\n` : `${r.body}\n\n`);
  }
}
