#!/usr/bin/env node
// Usage: node rational-trains/quality/train-status.mjs --train N | --pr N [--post] [--debounce <stamp>]   (exit 2: no train given)
// Keeps the train issue's one status comment from the journal; without --post it prints the comment.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { gcloudToken, ofRepo, query, writeStore } from './journal.mjs';
import { ownComment, portsOn, putOwnComment, whyOf, withoutGoesOn } from './host.mjs';
import { productRepo, valueOf, webOf } from '../lib/code-host/hosts.mjs';
import { historyOn, insertBefore, readScorecard, scorecardBlock, scorecardRows } from './history.mjs';
import { stampFile } from './refresh.mjs';
import { failingReviewers, renderStatus, staleStatus, STATUS_MARK } from './ride.mjs';
import { nowState, sinceMarker } from './summary.mjs';
import { beatCars, beatFresh, flagText, readBeat, runOrder } from '../train/beat-file.mjs';
import { fetchCar } from './sync.mjs';
import { BILLING, syncRows } from './reviews.mjs';
import { failureOf } from '../cloud-reviewer/lib/ladder.mjs';
import { CAR_DEFAULT, CAR_DEFAULT_ERROR } from '../lib/reviewers.mjs';
import { journalBlock, readJournal } from '../train/render.mjs';
import { isMain } from '../lib/main.mjs';
import { bqIso, utcMinute } from '../lib/time.mjs';
import { isProductLive } from '../lib/product.mjs';
import { carriedIssues, planRow } from '../lib/issue-refs.mjs';
import { cacheDir } from '../lib/files.mjs';
import { tryHold } from '../lib/lock.mjs';
import { boundedRead, CLOUD_BUDGET, OVER_BUDGET, READ_BUDGET } from './bounded-read.mjs';

const V = '`{{project}}.{{dataset}}';
// This deployment's rows only: a car issue or PR number is its repository's.
const MINE = ofRepo();
// A whole-train review has no round and counts in the cost only: train-reviews.mjs isTrainReview must agree.
const CAR_ROUND = 'round IS NOT NULL';
const ints = (xs) => [...new Set(xs.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
/** Branch names as SQL strings: only the characters a branch here has. */
const branchList = (xs) => [...new Set(xs.filter((b) => /^[A-Za-z0-9/_.-]+$/.test(b ?? '')))].map((b) => `'${b}'`);

/** @typedef {import('./host.mjs').Tracker} Tracker */
/** @typedef {import('./host.mjs').Gh} Gh */

/** @param {number | string} train @param {{ gh?: Gh, tracker?: Tracker }} [o] */
export function subIssues(train, { gh, tracker = portsOn(gh).tracker } = {}) {
  const { issue, cars } = valueOf(tracker.withCars(Number(train), ['body'], ['number', 'title', 'state']));
  // The plan table's cars; a sub-issue with no row is a manual tail (#1829). null: the body was not read.
  const planned = typeof issue.body === 'string' ? issue.body.split('\n').flatMap((line) => [planRow(line)?.car ?? [], carriedIssues(line)].flat()) : null;
  return { repoUrl: webOf(productRepo()).repository, issues: cars, planned };
}

/** @param {{ number: number }[]} issues @param {{ token?: string, queryImpl?: typeof query, from?: 'read' | 'write' }} [opts] */
export async function readTrain(issues, { token, queryImpl = query, from = 'read' } = {}) {
  const numbers = ints(issues.map((i) => i.number));
  const run = (sql) => queryImpl(sql, { token, from });
  const cars = numbers.length ? await run(`SELECT pr, car_issue, version, state, branch, merge_commit, opened_at FROM ${V}.cars_latest\` WHERE car_issue IN (${numbers.join(',')}) AND ${MINE}`) : [];
  // The newest PR of each car: a car redone in a second PR is that PR.
  const prOf = new Map();
  for (const c of cars.sort((a, b) => Number(a.opened_at) - Number(b.opened_at))) prOf.set(Number(c.car_issue), c);
  const prs = ints([...prOf.values()].map((c) => c.pr));
  const branches = branchList([...prOf.values()].map((c) => c.branch));
  if (!prs.length) return { prOf, reviews: [], events: [], tests: [], failed: [] };
  const [reviews, events, tests, failed] = await Promise.all([
    run(`SELECT pr, reviewer, COUNTIF(${CAR_ROUND}) AS rounds, SUM(IF(${CAR_ROUND}, kept, 0)) AS kept, SUM(IF(${CAR_ROUND}, verified_real, 0)) AS real, SUM(IF(${CAR_ROUND}, verified_false, 0)) AS false_, SUM(cost_usd) AS cost, COUNTIF(cost_usd IS NULL) AS cost_unknown, billing FROM ${V}.review_runs_latest\` WHERE pr IN (${prs.join(',')}) AND ${MINE} GROUP BY pr, reviewer, billing`),
    run(`SELECT event_id, stage, pr, ts, reviewer, head, detail FROM ${V}.car_events_latest\` WHERE pr IN (${prs.join(',')}) AND ${MINE} ORDER BY ts`),
    run(`SELECT run_id, pr, branch, \`commit\`, started_at, wall_seconds, run_seconds, verdict, report_url, log_url, cost_usd FROM ${V}.test_runs_latest\` WHERE (pr IN (${prs.join(',')})${branches.length ? ` OR branch IN (${branches.join(',')})` : ''}) AND NOT IFNULL(coverage_build, FALSE) AND NOT IFNULL(dirty, FALSE) AND ${MINE} ORDER BY started_at DESC`),
    // #736: a car's run whose gate failed is no round; failureOf says which, as the car report does.
    run(`SELECT pr, reviewer, head, gate, changed_read, changed_files FROM ${V}.review_runs_latest\` WHERE pr IN (${prs.join(',')}) AND ${CAR_ROUND} AND gate IS NOT NULL AND gate NOT LIKE 'PASS%' AND ${MINE}`),
  ]);
  return { prOf, reviews, events, tests, failed };
}

export function runEvents(run, recorded) {
  if (recorded.has(`${run.run_id}:tests_start`)) return [];
  const start = bqIso(run.started_at);
  const seconds = Number(run.wall_seconds ?? run.run_seconds);
  // With no duration it is not drawn: an old run would read as still running.
  if (!start || !(Number.isFinite(seconds) && seconds > 0)) return [];
  return [
    { event_id: `${run.run_id}:tests_start`, stage: 'tests_start', ts: start, head: run.commit },
    { event_id: `${run.run_id}:tests_end`, stage: 'tests_end', ts: new Date(Date.parse(start) + seconds * 1000).toISOString(), head: run.commit, detail: run.verdict },
  ];
}


/** Each reviewer's rounds, findings and cost on one car, less the rounds whose gate failed. @param {any[]} reviews @param {any[]} failed */
function reviewerSums(reviews, failed) {
  /** @type {Record<string, any>} */
  const byReviewer = {};
  for (const r of reviews) {
    const was = byReviewer[r.reviewer] ?? { rounds: 0, kept: 0, real: 0, false: 0, cost: 0, costUnknown: 0, bills: [] };
    const cost = Number(r.cost ?? 0);
    const costUnknown = Number(r.cost_unknown ?? 0);
    byReviewer[r.reviewer] = {
      rounds: was.rounds + Number(r.rounds),
      kept: was.kept + Number(r.kept),
      real: was.real + Number(r.real),
      false: was.false + Number(r.false_),
      cost: was.cost + cost,
      costUnknown: was.costUnknown + costUnknown,
      bills: [...was.bills, { billing: r.billing ?? BILLING[r.reviewer], cost, costUnknown }],
    };
  }
  for (const f of failed) {
    const why = failureOf(f.gate, { changedRead: f.changed_read, changedFiles: f.changed_files });
    const r = byReviewer[f.reviewer];
    if (!why || !r) continue;
    byReviewer[f.reviewer] = { ...r, rounds: Math.max(0, r.rounds - 1), failed: why };
  }
  return byReviewer;
}

// The conductor's run order (`order`) first; then started cars by when their PR opened; then GitHub's order.
export function assembleCars(issues, { prOf, reviews, events, tests, failed = [] }, { order = [], planned = null } = {}) {
  const cars = issues.map((issue, index) => {
    const c = prOf.get(Number(issue.number));
    const pr = c ? Number(c.pr) : null;
    const mine = (rows) => rows.filter((r) => Number(r.pr) === pr);
    // A PR that closed two issues once had the other one's filing recorded: only the car's own counts.
    const runs = pr ? tests.filter((t) => Number(t.pr) === pr || (t.pr == null && c?.branch && t.branch === c.branch)) : [];
    const recorded = pr ? mine(events).filter((e) => e.stage !== 'issue_opened' || e.detail === `#${issue.number}`).map((e) => ({ ...e, ts: bqIso(e.ts) })) : [];
    const ids = new Set(recorded.map((e) => e.event_id));
    // Only events say "running": a run whose end is not in the data ended before ends were kept.
    const ride = [...recorded, ...runs.flatMap((r) => runEvents(r, ids))];
    const live = ride.filter((e) => isProductLive(e)).at(-1) ?? ride.filter((e) => e.stage === 'live').at(-1);
    const byReviewer = reviewerSums(mine(reviews), mine(failed));
    return {
      index,
      issue: Number(issue.number),
      title: issue.title,
      // The car issue closed: past development, whatever an old heartbeat still says of it.
      closed: issue.state === 'CLOSED',
      tail: !!planned?.length && !planned.includes(Number(issue.number)),
      pr,
      version: c?.version ?? null,
      state: c?.state ?? null,
      merge: c?.merge_commit ?? null,
      opened: c?.opened_at != null ? bqIso(c.opened_at) : null,
      live: live?.ts ?? null,
      events: ride,
      reviews: byReviewer,
      tests: runs,
    };
  });
  const started = cars.filter((c) => c.opened).sort((a, b) => Date.parse(a.opened) - Date.parse(b.opened));
  const ride = [...started, ...cars.filter((c) => !c.opened)];
  const place = new Map((order ?? []).map((n, i) => [Number(n), i]));
  if (!place.size) return ride;
  return [...ride.filter((c) => place.has(c.issue)).sort((a, b) => place.get(a.issue) - place.get(b.issue)), ...ride.filter((c) => !place.has(c.issue))];
}

export function withBeat(cars, beat, { now = new Date().toISOString() } = {}) {
  const held = beatCars(beat);
  if (!held.size) return cars;
  const word = beatFresh(beat, new Date(now)) ? 'running' : 'running?';
  return cars.map((c) => (held.has(c.issue) && c.state !== 'MERGED' && c.state !== 'CLOSED' && !c.closed ? { ...c, beat: word } : c));
}

/** @param {number | string} pr @param {{ branch?: string | null, token?: string, queryImpl?: typeof query, strict?: boolean } & import('./journal.mjs').From} [opts] */
export async function carRideEvents(pr, { branch = null, token, queryImpl = query, strict = false, from = 'read' } = {}) {
  try {
    const n = ints([pr])[0];
    if (!n) return [];
    const auth = token ?? gcloudToken();
    const b = branchList([branch]);
    const [events, runs] = await Promise.all([
      queryImpl(`SELECT event_id, stage, pr, ts, reviewer, head, detail FROM ${V}.car_events_latest\` WHERE pr = ${n} AND stage != 'issue_opened' AND ${MINE} ORDER BY ts`, { token: auth, from }),
      queryImpl(`SELECT run_id, pr, branch, \`commit\`, started_at, wall_seconds, run_seconds, verdict FROM ${V}.test_runs_latest\` WHERE (pr = ${n}${b.length ? ` OR branch = ${b[0]}` : ''}) AND NOT IFNULL(coverage_build, FALSE) AND NOT IFNULL(dirty, FALSE) AND ${MINE}`, { token: auth, from }),
    ]);
    /** @type {import('./journal.mjs').Row[]} */
    const recorded = events.map((e) => ({ ...e, ts: bqIso(e.ts) }));
    const ids = new Set(recorded.map((e) => e.event_id));
    return [...recorded, ...runs.flatMap((r) => runEvents(r, ids))];
  } catch (error) {
    // strict: the caller writes from the ride, and an empty ride would overwrite good values.
    if (strict) throw error;
    process.stderr.write(`== the ride: not drawn (${String(error?.message ?? error).split('\n')[0].slice(0, 200)}); the report goes out without it\n`);
    return [];
  }
}

export const FACTORY_CENTER = Object.freeze({ name: "the Factory Center's Telemetry tab", url: 'http://127.0.0.1:8787/#telemetry' });

/** Off, the Factory Center stands where #97 stood (#1281). */
/** @param {{ gh?: Gh, tracker?: Tracker, on?: typeof historyOn }} [o] */
export function earlierTrains({ gh, tracker, on = historyOn } = {}) {
  let shown = true;
  try {
    shown = on();
  } catch (error) {
    // A bad value costs the link, never the status (#1281).
    process.stderr.write(`== Earlier trains: ${String(error?.message ?? error).split('\n')[0].slice(0, 200)}; #97's link kept\n`);
  }
  if (!shown) return FACTORY_CENTER;
  const url = historyUrl({ gh, tracker });
  return url ? { name: 'Quality history', url } : null;
}

/** @param {{ gh?: Gh, tracker?: Tracker }} o */
function historyUrl({ gh, tracker }) {
  try {
    return valueOf((tracker ?? portsOn(gh).tracker).issues({ state: 'all', labels: ['quality-history'], limit: 1 }, ['url']))[0]?.url ?? null;
  } catch {
    return null;
  }
}

/** @param {number | string} pr @param {{ gh?: Gh }} [opts] */
function trainOf(pr, { gh } = {}) {
  const { node, checkRuns } = fetchCar(pr, gh ? { gh } : {});
  return syncRows(node, checkRuns).car.train_issue;
}

const DEBOUNCE_MS = 20_000;

export function isLatest(pr, token, dir) {
  try {
    return fs.readFileSync(stampFile(pr, dir), 'utf8').trim() === token;
  } catch {
    return true;
  }
}

/** @param {number | string} train @param {{ gh?: Gh, tracker?: Tracker }} [o] */
export const myStatus = (train, { gh, tracker = portsOn(gh).tracker } = {}) => ownComment(tracker, train, STATUS_MARK);

// #1454: on the local journal one read of v_train_scorecard passed 4 GB, and every car event started one.
// A train's block is read at most once in this window (a failed read too), and each read runs inside a budget.
export const SCORECARD_MAX_AGE_MS = 30 * 60_000;
const HISTORY = new URL('./history.mjs', import.meta.url).href;
const cacheOf = (train, dir) => path.join(dir, `scorecard-${Number(train)}.json`);

function cached(train, dir, clock) {
  try {
    const c = JSON.parse(fs.readFileSync(cacheOf(train, dir), 'utf8'));
    return clock() - Number(c.at) < SCORECARD_MAX_AGE_MS && typeof c.block === 'string' && (c.mark ?? null) === dropMark(train, dir) ? c : null;
  } catch {
    return null;
  }
}

// #1829: a fresh request leaves a new mark; a block read before it is never kept, and one kept under an older mark is never read.
const droppedOf = (train, dir) => path.join(dir, `scorecard-${Number(train)}.dropped`);
function dropMark(train, dir) {
  if (!dir) return null;
  try {
    return fs.readFileSync(droppedOf(train, dir), 'utf8');
  } catch {
    return null;
  }
}

function keep(train, dir, entry, mark) {
  try {
    if (dropMark(train, dir) !== mark) return;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(cacheOf(train, dir), JSON.stringify({ ...entry, mark }));
  } catch {
    // No cache: the next refresh reads again.
  }
}

/** readScorecard() inside its budget (`quality/bounded-read.mjs`), or BigQuery's inside CLOUD_BUDGET. @param {{ token?: string, budget?: import('./bounded-read.mjs').Budget, history?: string, from?: 'read' | 'write' }} [opts] @returns {Promise<Record<string, any>[]>} */
export const boundedScorecard = ({ token, from = 'read', budget = from === 'write' ? CLOUD_BUDGET : READ_BUDGET, history = HISTORY } = {}) => boundedRead({ module: history, name: 'readScorecard', args: { token: token ?? null, from }, budget });

/** The local copy's scorecard past its budget is read once more from BigQuery, where the journal is written (#1599). @param {typeof boundedScorecard} readImpl @param {string | undefined} token @param {typeof writeStore} writes @param {'read' | 'write'} [from] */
const scorecardRead = (readImpl, token, writes, from = 'read') =>
  readImpl({ token, from }).catch((error) => {
    const said = String(error?.message ?? error).split('\n')[0];
    if (!OVER_BUDGET.test(said) || writes() === 'sqlite' || from === 'write') throw error;
    process.stderr.write(`== train status: the local copy's scorecard is over its budget (${said}); read from BigQuery\n`);
    return readImpl({ token, from: 'write' });
  });

/** @param {number | string} train @param {{ token?: string, queryImpl?: typeof query, gh?: Gh, tracker?: Tracker, now?: string, dir?: string | null, clock?: () => number, readImpl?: typeof boundedScorecard, fresh?: boolean, writes?: typeof writeStore, from?: 'read' | 'write' }} [opts] */
export async function trainScorecard(train, { token, queryImpl, gh, tracker, now, dir = null, clock = Date.now, readImpl = boundedScorecard, fresh = false, writes = writeStore, from = 'read' } = {}) {
  const old = dir && !fresh ? cached(train, dir, clock) : null;
  if (old) {
    if (old.why) process.stderr.write(`== train status: the scorecard was not read at ${new Date(old.at).toISOString()} (${old.why}); the status goes out without it until ${new Date(old.at + SCORECARD_MAX_AGE_MS).toISOString()}\n`);
    return old.block;
  }
  const mark = dropMark(train, dir);
  try {
    // A stood-in query (a test) is read as it is; the real one inside its budget.
    const rows = queryImpl ? await readScorecard({ token, queryImpl, from }) : await scorecardRead(readImpl, token, writes, from);
    const block = rows.some((r) => Number(r.train_issue) === Number(train)) ? scorecardBlock(scorecardRows(rows, { ghImpl: gh, tracker, now }).find((r) => Number(r.train_issue) === Number(train))) : '';
    if (dir) keep(train, dir, { at: clock(), block }, mark);
    return block;
  } catch (error) {
    const why = String(error?.message ?? error).split('\n')[0].slice(0, 160);
    if (dir) keep(train, dir, { at: clock(), block: '', why }, mark);
    process.stderr.write(`== train status: the scorecard was not read (${why}); the status goes out without it\n`);
    return '';
  }
}

/** @param {number | string} train @param {{ token?: string, queryImpl?: typeof query, from?: 'read' | 'write' }} [opts] */
async function trainJournal(train, { token, queryImpl, from = 'read' } = {}) {
  try {
    const journal = await readJournal([Number(train)], { token, from, ...(queryImpl ? { queryImpl } : {}) });
    return journalBlock({ row: journal.trains.get(Number(train)) ?? null, steps: journal.steps.get(Number(train)) ?? [] });
  } catch (error) {
    process.stderr.write(`== train status: the journal was not read (${String(error?.message ?? error).split('\n')[0].slice(0, 160)}); the status goes out without it\n`);
    return '';
  }
}

// #1454: one build of a train's status at a time. Every request writes a new generation; a request that finds a
// build running leaves it to that build, whose owner builds again while a newer generation stands (also after
// letting go, so a request made in the handoff is not lost). The kernel lock ends with its process.
const STATUS_PASSES = 10;
const lockOf = (train, dir) => path.join(dir, `status-${Number(train)}.lock`);
const askedOf = (train, dir) => path.join(dir, `status-${Number(train)}.pending`);
function generation(train, dir) {
  try {
    return fs.readFileSync(askedOf(train, dir), 'utf8');
  } catch {
    return null;
  }
}

// #1498: dropped, not only skipped, so a build that holds the lock reads it fresh too.
function dropScorecard(train, dir, fresh) {
  if (!fresh || !dir) return;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(droppedOf(train, dir), crypto.randomUUID());
  } catch {
    // No mark: a build already running may still keep its block, as before #1829.
  }
  fs.rmSync(cacheOf(train, dir), { force: true });
}

// #1498: a later pass reads the newest beat from disk and the scorecard its first pass cached.
const passOpts = (opts, pass) => (pass === 0 ? opts : { ...opts, beat: undefined, freshScorecard: false });

/** @typedef {{ ok: boolean, body?: string, failing?: ReturnType<typeof failingReviewers>, skipped?: boolean, superseded?: boolean, error?: string }} StatusResult */

// Never throws. A stood-in query (a test) takes no lock and keeps no scorecard unless it names `dir`.
/** @param {number | string} train @param {Parameters<typeof buildStatus>[1] & { dir?: string | null, holdImpl?: typeof tryHold }} [opts] @returns {Promise<StatusResult>} */
export async function updateTrainStatus(train, opts = {}) {
  const dir = opts.dir !== undefined ? opts.dir : opts.queryImpl == null ? cacheDir('quality') : null;
  dropScorecard(train, dir, opts.freshScorecard);
  if (!opts.post || !dir) return buildStatus(train, { ...opts, dir });
  const hold = opts.holdImpl ?? tryHold;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(askedOf(train, dir), crypto.randomUUID());
  } catch {
    return buildStatus(train, { ...opts, dir });
  }
  /** @type {StatusResult} */
  let result = { ok: true, body: '', failing: [], skipped: true };
  // Past the last pass, the next event or heartbeat writes the newest state.
  for (let pass = 0; pass < STATUS_PASSES; pass++) {
    let fd = null;
    try {
      fd = hold(lockOf(train, dir));
    } catch (error) {
      // No lock to be had (flock missing, the folder unwritable): built unlocked, as before #1454, never thrown.
      process.stderr.write(`== train status: #${train}: no lock (${whyOf(error)}); built without one\n`);
      return buildStatus(train, { ...opts, dir });
    }
    if (fd == null) {
      if (pass === 0) process.stderr.write(`== train status: #${train}: another build runs; it writes this request too\n`);
      return result;
    }
    let gen = null;
    try {
      gen = generation(train, dir);
      result = await buildStatus(train, { ...passOpts(opts, pass), dir, latest: () => generation(train, dir) === gen });
    } finally {
      fs.closeSync(fd);
    }
    if (generation(train, dir) === gen) return result;
  }
  return result;
}

// `latest()` is asked again right before the write: a refresh that waited out rate limits
// would otherwise post an older body over a newer refresh's.
/** @param {number | string} train @param {{ post?: boolean, gh?: Gh, ghRaw?: Gh, tracker?: Tracker, token?: string, queryImpl?: typeof query, now?: string, beat?: ReturnType<typeof readBeat>, beatDir?: string, latest?: () => boolean, configured?: string[], dir?: string | null, freshScorecard?: boolean, from?: 'read' | 'write' }} [opts] @returns {Promise<StatusResult>} */
async function buildStatus(train, { post = false, gh, ghRaw, tracker: given, token, queryImpl, now, beat, beatDir, latest = () => true, configured = CAR_DEFAULT_ERROR ? [] : [...CAR_DEFAULT], dir = null, freshScorecard = false, from = 'read' } = {}) {
  const stillLatest = () => {
    if (latest()) return true;
    process.stderr.write(`== train status: #${train}: a later refresh was asked for while this one was built; it writes nothing\n`);
    return false;
  };
  let existing = null;
  /** @type {string | null} */
  let sent = null;
  let tracker = given;
  try {
    tracker ??= portsOn(ghRaw).tracker;
    if (post) existing = myStatus(train, { tracker });
    const { repoUrl, issues, planned } = subIssues(train, { gh, tracker: given });
    const auth = token ?? gcloudToken();
    const data = await readTrain(issues, { token: auth, queryImpl, from });
    const heard = heardOf(train, { beat, beatDir, queryImpl });
    const at = now ?? new Date().toISOString();
    const cars = withBeat(assembleCars(issues, data, { order: runOrder(heard), planned }), heard, { now: at });
    // The Now: line carries, hidden, when its state began: train-watch counts from it.
    const state = nowState(cars, { now: at, beat: heard });
    const status = renderStatus({ train: Number(train), repoUrl, cars, configured, updated: now, now, nowText: nowTextOf(state, heard), earlier: earlierTrains({ tracker }), onMachine: writeStore() === 'sqlite' });
    const [journal, scorecard] = await Promise.all([trainJournal(train, { token: auth, queryImpl, from }), trainScorecard(train, { token: auth, queryImpl, tracker, now, dir, fresh: freshScorecard, from })]);
    const body = insertBefore(status, [laneWatchBlock(heard), journal.trimEnd(), scorecard].filter(Boolean).join('\n\n'), ['**The ride**', '_No ride yet']);
    const failing = failingReviewers(cars);
    if (post && !stillLatest()) return { ok: true, body, failing, superseded: true };
    if (post) {
      sent = body;
      putOwnComment(tracker, train, body, existing);
    }
    return { ok: true, body, failing };
  } catch (error) {
    return notRefreshed(train, error, { keep: post && existing, existing, sent, stillLatest, tracker, now });
  }
}

// A stood-in BigQuery (a test) reads no beat file unless it names the directory: never this machine's own.
function heardOf(train, { beat, beatDir, queryImpl }) {
  if (beat !== undefined) return beat;
  if (beatDir) return readBeat(train, { dir: beatDir });
  return queryImpl == null ? readBeat(train) : null;
}

/** The beat's lane-watch flags (#1585): pid, lane, car, age, kind and route, never a command. */
export function laneWatchBlock(beat) {
  const flags = Array.isArray(beat?.laneWatch?.flags) ? beat.laneWatch.flags : [];
  if (!flags.length) return '';
  return [`**Lane watch** (the beat of ${utcMinute(beat.laneWatch.at) ?? 'an unknown time'}, \`train/lane-watch.mjs\`):`, ...flags.map((f) => `- ⛔ ${flagText(f)}`)].join('\n');
}

const nowTextOf = (state, heard) => `${state.text}${heard?.account ? ` Claude account: \`${heard.account}\` (#1778).` : ''}${sinceMarker(state.since)}`;

/**
 * The comment to call stale. #2987: once `sent` may have been written, an account of the factory's own reads its comment again:
 * none, which the host may still be making, and the one sent are both left alone. @param {number | string} train @param {{ existing: any, sent: string | null, tracker: Tracker }} o
 */
function lastGood(train, { existing, sent, tracker }) {
  if (sent == null || !valueOf(tracker.account()).formerly) return existing;
  const mine = myStatus(train, { tracker });
  return mine && !mine.former && withoutGoesOn(mine.body).trim() !== sent.trim() ? mine : null;
}

/** @param {number | string} train @param {unknown} error @param {{ keep: any, existing: any, sent: string | null, stillLatest: () => boolean, tracker: any, now?: string }} o @returns {StatusResult} */
function notRefreshed(train, error, { keep, existing, sent, stillLatest, tracker, now }) {
  const reason = whyOf(error);
  process.stderr.write(`== train status: not refreshed (${reason}); nothing else is affected\n`);
  try {
    // The last good body stays, saying it is stale; with none, nothing is posted.
    const last = keep && lastGood(train, { existing, sent, tracker });
    if (last && stillLatest()) putOwnComment(tracker, train, staleStatus(last.body, 'the data could not be read', now), last);
  } catch (again) {
    process.stderr.write(`== train status: #${train}: the last status stands with no word that it is stale (${whyOf(again)})\n`);
  }
  return { ok: false, error: reason };
}

if (isMain(import.meta.url)) {
  const { values: a } = parseArgs({ options: { train: { type: 'string' }, pr: { type: 'string' }, post: { type: 'boolean', default: false }, debounce: { type: 'string' } } });
  // A debounced refresh steps aside when a later one of the same PR was asked for meanwhile.
  if (a.debounce && Number(a.pr)) {
    await new Promise((resolve) => setTimeout(resolve, DEBOUNCE_MS));
    if (!isLatest(Number(a.pr), a.debounce)) process.exit(0);
  }
  let train = Number(a.train);
  if (!train && Number(a.pr)) {
    try {
      train = trainOf(Number(a.pr));
    } catch (error) {
      process.stderr.write(`== train status: no train for PR #${a.pr} (${String(error?.message ?? error).slice(0, 160)})\n`);
    }
    if (!train) process.exit(0);
  }
  if (!train) {
    process.stderr.write('usage: train-status.mjs --train N | --pr N [--post]\n');
    process.exit(2);
  }
  // A newer refresh of any car of the train is the build's own generation now (#1454), not this PR's stamp.
  const result = await updateTrainStatus(train, { post: a.post });
  if (result.ok) process.stdout.write(`${result.body}\n`);
  process.exitCode = result.ok ? 0 : 1;
}
