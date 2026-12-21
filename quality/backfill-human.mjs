#!/usr/bin/env node
// Recomputes every recorded human equivalent and prints each change, old -> new, with why; --post writes the rows and board.
//   node rational-trains/quality/backfill-human.mjs [--pr N ...] [--post]
// Reads each PR's merge commit with git: run it from a clone that can fetch from origin.
import fs from 'node:fs';
import { parseArgs } from 'node:util';

import { gcloudToken, ofRepo, query, writersColumns } from './journal.mjs';
import { ghText } from './gh.mjs';
import { carSummary, mySummary, rememberCostRows } from './car-summary.mjs';
import { historyLine, updateHistory } from './history.mjs';
import { diffFiles, humanHours, isReleaseHead, movedLines } from './human.mjs';
import { boardOn } from './board.mjs';
import { boardFields, completeFiles, itemState, roundsOf, writesFor } from './project-fields.mjs';
import { writeValues } from '../lib/code-host/github/board.mjs';
import { LATE_COLUMNS, record } from './record.mjs';
import { local } from './ride.mjs';
import { myStatus, updateTrainStatus } from './train-status.mjs';
import { isMain } from '../cloud-reviewer/lib/main.mjs';
import { bqIso, bqMs } from '../lib/time.mjs';
import { zoneName } from '../lib/config.mjs';

const T = '`{{project}}.{{dataset}}';
// A PR or car issue number is its repository's: every read is scoped to this deployment.
const MINE = ofRepo();
const FIELD = 'Human equivalent (h)';
export const SOURCE = 'backfill-human';
// Never `repo`: the journal's writer stamps it, and only for a deployment that names itself.
const COLUMNS = writersColumns(JSON.parse(fs.readFileSync(new URL('./schema/car_costs.json', import.meta.url), 'utf8')));
const OWN = new Set(['pr', 'recorded_at', 'source', 'human_hours']);

const signed = (h) => `${h > 0 ? '+' : h < 0 ? '−' : '±'}${Math.abs(h)} h`;

export function recompute({ cost, car = null, reviews = [], files = [], lines = null }) {
  const rounds = roundsOf(reviews);
  const head = car?.branch ?? null;
  const release = isReleaseHead(head);
  const old = cost.human_hours == null ? null : Number(cost.human_hours);
  const before = humanHours({ files, rounds });
  // GitHub's list stops at 100 files: the rest are priced from the diff, as projectFields prices them.
  const all = release ? { files, unlisted: 0 } : completeFiles(files, lines);
  const listed = humanHours({ files: all.files, rounds });
  const next = humanHours({ files: all.files, lines, rounds, head });
  const pairs = lines && !release ? [...movedLines(lines).values()].reduce((s, m) => s + m.added, 0) : 0;
  const why = [];
  if (release) why.push(`a train's release PR (${head}): its lines are its cars'`);
  else {
    if (old != null && before !== old) why.push(`the old formula on today's inputs gives ${before} h (rounds now ${rounds}) ${signed(before - old)}`);
    if (listed !== before) why.push(`${all.unlisted} files past GitHub's first 100, now priced ${signed(listed - before)}`);
    if (next !== listed) why.push(`${pairs} moved lines ${signed(next - listed)}`);
    if (!lines) why.push('merge commit not readable with git: no moved lines found');
  }
  return { pr: Number(cost.pr), car_issue: cost.car_issue == null ? null : Number(cost.car_issue), train_issue: car?.train_issue == null ? null : Number(car.train_issue), head, old, next, pairs, rounds, unlisted: all.unlisted, why, changed: old !== next };
}

export function backfillRow(latest, hours, recordedAt) {
  const row = { pr: Number(latest.pr), recorded_at: recordedAt, source: SOURCE };
  // A late column the stored row lacks stays out: the table may not have it yet (#802).
  for (const c of COLUMNS) if (!OWN.has(c) && (c in latest || !LATE_COLUMNS.car_costs.includes(c))) row[c] = latest[c] ?? null;
  for (const c of ['car_issue', 'session_requests', ...LATE_COLUMNS.car_costs]) if (row[c] != null) row[c] = Number(row[c]);
  row.human_hours = hours;
  return row;
}

// Must match projectFields: unknown (left alone) when a PR of the car has no row or no hours.
export function boardTotals(issues, { rows, carPrs }) {
  const out = new Map();
  for (const issue of issues) {
    const mine = rows.filter((r) => Number(r.car_issue) === issue);
    const prs = carPrs.get(issue) ?? [];
    if (!mine.length || prs.some((pr) => !mine.some((r) => Number(r.pr) === pr)) || mine.some((r) => r.human_hours == null)) continue;
    out.set(issue, Math.round(mine.reduce((s, r) => s + Number(r.human_hours), 0) * 2) / 2);
  }
  return out;
}

export const trainsOf = (changes) => [...new Set(changes.map((c) => c.train_issue ?? (isReleaseHead(c.head) ? c.car_issue : null)).filter(Boolean))].sort((a, b) => a - b);

const prView = (pr, { gh }) => JSON.parse(gh(['pr', 'view', String(pr), '--json', 'files,headRefName,mergeCommit']));

const inList = (prs) => prs.map(Number).filter(Number.isInteger).join(', ');

// Throws when a write fails (the rows, a board write); the refreshes after it only warn.
/** @param {{ prs?: (string | number)[], post?: boolean, gh?: typeof ghText, queryImpl?: typeof query, recordImpl?: typeof record, diffImpl?: typeof diffFiles, statusImpl?: typeof updateTrainStatus, hasStatusImpl?: typeof myStatus, summaryImpl?: typeof carSummary, hasSummaryImpl?: typeof mySummary, historyImpl?: typeof updateHistory, settleMs?: number, token?: string, log?: (s: string) => void, now?: () => string }} [opts] */
export async function backfill({ prs = [], post = false, gh = ghText, queryImpl = query, recordImpl = record, diffImpl = diffFiles, statusImpl = updateTrainStatus, hasStatusImpl = myStatus, summaryImpl = carSummary, hasSummaryImpl = mySummary, historyImpl = updateHistory, settleMs = 15_000, token, log = (s) => process.stdout.write(`${s}\n`), now = () => new Date().toISOString() } = {}) {
  // Refused before any read: a dropped --pr left `WHERE pr IN ()` and a SQL error.
  const bad = prs.filter((pr) => !(Number.isInteger(Number(pr)) && Number(pr) > 0 && /^\d+$/.test(String(pr).trim())));
  if (bad.length) throw new Error(`--pr takes PR numbers, not ${bad.map((pr) => JSON.stringify(String(pr))).join(', ')}`);
  const auth = token ?? gcloudToken();
  const run = (sql) => queryImpl(sql, { token: auth, from: 'write' });
  const only = ` WHERE ${prs.length ? `pr IN (${inList(prs)}) AND ` : ''}${MINE}`;
  const costs = await run(`SELECT * FROM ${T}.car_costs_latest\`${only} ORDER BY pr`);
  if (!costs.length) return { changes: [], rows: [], board: [] };
  const list = inList(costs.map((c) => c.pr));
  const [cars, reviews] = await Promise.all([
    run(`SELECT pr, car_issue, train_issue, branch, merge_commit, merged_at FROM ${T}.cars_latest\` WHERE pr IN (${list}) AND ${MINE}`),
    run(`SELECT pr, round, source FROM ${T}.review_runs_latest\` WHERE pr IN (${list}) AND ${MINE}`),
  ]);
  const carOf = new Map(cars.map((c) => [Number(c.pr), c]));
  const changes = [];
  const all = [];
  for (const cost of costs) {
    const pr = Number(cost.pr);
    const view = prView(pr, { gh });
    /** @type {import('./journal.mjs').Row} */
    const car = { ...(carOf.get(pr) ?? {}), branch: view.headRefName ?? carOf.get(pr)?.branch ?? null };
    const commit = view.mergeCommit?.oid ?? car.merge_commit ?? null;
    const lines = commit && !isReleaseHead(car.branch) ? diffImpl(commit) : null;
    const r = recompute({ cost, car, reviews: reviews.filter((x) => Number(x.pr) === pr), files: view.files ?? [], lines });
    r.merged_at = car.merged_at ?? null;
    all.push(r);
    if (r.changed) changes.push(r);
  }
  for (const c of changes) log(`#${c.pr} (car #${c.car_issue}${c.train_issue ? `, train #${c.train_issue}` : ''}): ${c.old} → ${c.next} h · ${c.why.join('; ')}`);
  const unread = all.filter((c) => c.why.some((w) => w.startsWith('merge commit not readable')));
  if (unread.length) log(`!! merge commit not readable for ${unread.map((c) => `#${c.pr}`).join(', ')}: priced as before`);
  for (const c of all.filter((x) => x.unlisted)) log(`.. #${c.pr}: ${c.unlisted} files past GitHub's first 100, priced from the merge commit's diff`);
  log(`== ${changes.length} of ${all.length} PRs change: ${round(sum(all, 'old'))} h → ${round(sum(all, 'next'))} h`);

  // --post checks every car issue it read, so a re-run repairs a board a failed run left behind.
  const issues = [...new Set((post ? all : changes).map((c) => c.car_issue).filter((n) => n != null))];
  const carPrs = new Map();
  if (issues.length) {
    for (const r of await run(`SELECT pr, car_issue FROM ${T}.cars_latest\` WHERE car_issue IN (${inList(issues)}) AND ${MINE}`)) {
      const n = Number(r.car_issue);
      carPrs.set(n, [...(carPrs.get(n) ?? []), Number(r.pr)]);
    }
  }
  if (!post) {
    const sibling = issues.length ? await run(`SELECT pr, car_issue, human_hours FROM ${T}.car_costs_latest\` WHERE car_issue IN (${inList(issues)}) AND ${MINE}`) : [];
    const after = sibling.map((r) => ({ ...r, human_hours: changes.find((c) => c.pr === Number(r.pr))?.next ?? r.human_hours }));
    const board = boardOn() ? [...boardTotals(issues, { rows: after, carPrs }).entries()].map(([issue, hours]) => ({ issue, hours })) : [];
    for (const b of board) log(`board #${b.issue}: ${FIELD} → ${b.hours}`);
    log(`== trains to refresh: ${trainsOf(changes).map((t) => `#${t}`).join(', ') || 'none'}; then the Quality history. Dry run: nothing written.`);
    return { changes, all, rows: [], board };
  }

  // Read again right before the write: a row recorded since (a car's end) is the one copied.
  const fresh = new Map(changes.length ? (await run(`SELECT * FROM ${T}.car_costs_latest\` WHERE pr IN (${inList(changes.map((c) => c.pr))}) AND ${MINE}`)).map((r) => [Number(r.pr), r]) : []);
  const at = now();
  const rows = changes.filter((c) => fresh.has(c.pr)).map((c) => backfillRow(fresh.get(c.pr), c.next, at));
  if (rows.length) {
    const wrote = await recordImpl({ car_costs: rows });
    if (!wrote.ok) throw new Error(`car_costs not written (${wrote.error})`);
    // The summaries refreshed below read them before BigQuery may serve them.
    rememberCostRows(rows);
  }
  log(`== car_costs: ${rows.length} rows written (${SOURCE}, ${at})`);

  const sibling = issues.length ? await run(`SELECT * FROM ${T}.car_costs_latest\` WHERE car_issue IN (${inList(issues)}) AND ${MINE}`) : [];
  const after = sibling.map((r) => rows.find((x) => x.pr === Number(r.pr)) ?? r);
  const totals = boardOn() ? boardTotals(issues, { rows: after, carPrs }) : new Map();
  const board = [];
  if (totals.size) {
    const { projectId, fieldIds } = boardFields({ gh });
    const fieldId = fieldIds[FIELD];
    if (!fieldId) throw new Error(`the board has no field "${FIELD}"`);
    for (const [issue, hours] of totals) {
      const { id: itemId, values: current } = itemState(issue, { gh });
      const was = current[FIELD] ?? null;
      if (writeValues({ projectId, itemId, writes: writesFor({ fieldIds: { [FIELD]: fieldId }, values: { [FIELD]: hours }, current }) }, { gh })) {
        board.push({ issue, was, hours });
        log(`board #${issue}: ${FIELD} ${was ?? '–'} → ${hours}`);
      }
    }
  }
  log(`== board: ${boardOn() ? `${board.length} items written` : 'none (no board)'}`);

  // The refreshes read the views: wait until the streamed rows can be read.
  if (rows.length && settleMs) await new Promise((resolve) => setTimeout(resolve, settleMs));
  // A row another process streamed meanwhile but timed before ours is superseded by our copy: write it again.
  const repairs = rows.length ? supersededRows({ written: rows, fresh, recent: await run(`SELECT * FROM ${T}.car_costs\` WHERE pr IN (${inList(rows.map((r) => r.pr))}) AND source != '${SOURCE}' AND ${ofRepo(null, { raw: true })}`) }) : [];
  if (repairs.length) {
    const again = now();
    const fixed = repairs.map((r) => backfillRow(r, changes.find((c) => c.pr === Number(r.pr)).next, again));
    const wrote = await recordImpl({ car_costs: fixed });
    if (!wrote.ok) throw new Error(`car_costs: ${fixed.length} superseded rows not written again (${wrote.error})`);
    rememberCostRows(fixed);
    log(`== car_costs: ${fixed.length} rows written meanwhile by another process kept, with the new hours: ${fixed.map((r) => `#${r.pr}`).join(', ')}`);
  }
  const written = new Set(board.map((b) => b.issue));
  for (const train of trainsOf([...changes, ...all.filter((c) => written.has(c.car_issue))])) {
    let has = null;
    try {
      has = hasStatusImpl(train);
    } catch {
      has = null;
    }
    if (!has) {
      log(`train #${train}: no status comment, none made`);
      continue;
    }
    const s = await statusImpl(train, { post: true, token: auth, from: 'write' });
    log(`train #${train}: status ${s.ok ? 'refreshed' : `not refreshed (${s.error})`}`);
  }
  // One per car issue: a summary shows all of its PRs.
  const summaries = [...new Map(rows.filter((r) => r.car_issue != null).map((r) => [Number(r.car_issue), r.pr])).entries()];
  for (const [issue, pr] of summaries) {
    let has = null;
    try {
      has = hasSummaryImpl(issue);
    } catch {
      has = null;
    }
    if (!has) {
      log(`car #${issue}: no summary comment, none made`);
      continue;
    }
    const s = await summaryImpl(pr, { post: true, token: auth, from: 'write' });
    log(`car #${issue}: summary ${s.ok ? 'refreshed' : `not refreshed (${s.error})`}`);
  }
  const h = await historyImpl({ post: true, token: auth });
  log(h.ok ? historyLine(h) : `!! Quality history not refreshed (${h.error})`);
  return { changes, all, rows, board, repairs };
}

// NaN for none, so a comparison with it is false.
const msOf = (v) => bqMs(v) ?? NaN;

// Nothing for a PR with a row newer than ours: the repair, stamped later still, would roll car_costs_latest back past it.
export function supersededRows({ written, fresh, recent }) {
  const out = [];
  for (const w of written) {
    const from = msOf(fresh.get(Number(w.pr))?.recorded_at);
    const to = msOf(w.recorded_at);
    const ofPr = (recent ?? []).filter((r) => Number(r.pr) === Number(w.pr));
    if (ofPr.some((r) => msOf(r.recorded_at) > to)) continue;
    const lost = ofPr
      .filter((r) => r.source !== SOURCE && msOf(r.recorded_at) > from && msOf(r.recorded_at) <= to)
      .sort((a, b) => msOf(a.recorded_at) - msOf(b.recorded_at))
      .at(-1);
    if (lost) out.push(lost);
  }
  return out;
}

function sum(rows, key) {
  return rows.reduce((s, r) => s + (r[key] == null ? 0 : Number(r[key])), 0);
}
function round(h) {
  return Math.round(h * 2) / 2;
}

function windowTotals(all, { from, to, upTo = null }) {
  const day = (c) => {
    const at = bqIso(c.merged_at);
    return at ? local(at).slice(0, 10) : null;
  };
  const inside = all.filter((c) => day(c) && day(c) >= from && day(c) <= to && (upTo == null || c.pr <= upTo));
  return { prs: inside.length, old: round(sum(inside, 'old')), next: round(sum(inside, 'next')) };
}

if (isMain(import.meta.url)) {
  const { values: a } = parseArgs({ options: { pr: { type: 'string', multiple: true, default: [] }, post: { type: 'boolean', default: false } } });
  try {
    const r = await backfill({ prs: a.pr, post: a.post });
    if (r.all?.length && !a.pr.length) {
      const w = windowTotals(r.all, { from: '2026-10-05', to: '2026-10-09' });
      console.log(`== 5–9 October (merged, ${zoneName()}), ${w.prs} PRs: ${w.old} h → ${w.next} h`);
      const filed = windowTotals(r.all, { from: '2026-10-05', to: '2026-10-09', upTo: 703 });
      console.log(`== of which the PRs #713 counted (up to #703), ${filed.prs} PRs: ${filed.old} h → ${filed.next} h`);
    }
  } catch (error) {
    process.stderr.write(`== backfill-human: ${String(error?.message ?? error).split('\n')[0]}\n`);
    process.exitCode = 1;
  }
}
