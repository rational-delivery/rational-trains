#!/usr/bin/env node
// @ts-check
// node rational-trains/train/snapshot.mjs --now [--fresh]   writes snapshot.json now, as a road event would; --fresh reads the journal's own store
// snapshot.json after each road event; build() is pure, gather() reads nothing on GitHub (#833: the status source).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { productRepo, templatesOf } from '../lib/code-host/hosts.mjs';
import { config } from '../lib/config.mjs';
import { deploymentOf, readJson, stateDir } from '../lib/files.mjs';
import { gcloudToken, storageCalls, withToken } from '../lib/gcloud.mjs';
import { FIRST, folderTransport, NotJson, openInbox } from '../lib/inbox.mjs';
import { productLabel } from '../lib/product.mjs';
import { CLOSEOUT_REVIEWERS, closeoutReviewerList, displayName, inboxSpec, isMainModule, loadSettings, namesOf, primaryCheckout, REPO_ROOT } from '../lib/settings.mjs';
import { validateSnapshot } from '../lib/status-schema.mjs';
import { failureOf } from '../cloud-reviewer/lib/ladder.mjs';
import { bqIso } from '../lib/time.mjs';
import { STATUS_MOVES as MOVES, STATUS_STAGES, statusesOf } from '../quality/board-fields.mjs';
import { freshness, gcloudToken as journalToken, holdBigQuery, ofRepo, onOneStore, query, staleMs, trainEventRow, trainInputsSql } from '../quality/journal.mjs';
import { LATE_COLUMNS } from '../quality/record.mjs';
import { telemetryStatus } from '../quality/telemetry.mjs';
import { heartbeatFile, heartbeatOf, lanesFile } from './beat-file.mjs';
import { boxesOf, byVersion, closeOutHoldItems, dispatchHolds, ledgerOf, previousTrain } from './holds.mjs';
import { carPrs, carState, closedByHand } from './status/car-state.mjs';
import { attachedOf, membersOf } from './status/board-view.mjs';
import { reviewsFromInputs } from './status/closeout-reviews.mjs';
import { goCheckOf, goWaitOf, mergeWaitsOf, stopFromInputs } from './status/go-wait.mjs';
import { OBSERVED_FILE } from './plan-digest.mjs';
import { isAuthority, MERGE_STEP } from './authority.mjs';
import { diffFromInputs } from './status/diff-inputs.mjs';
import { chainOf, longest, ranPath } from './status/ran-path.mjs';
import { localFacts, machineOf } from './status/local-facts.mjs';
import { progressOf } from './status/progress.mjs';
import { STATE_LINE, stateOf } from './status/state-line.mjs';
import { behindActivated, heldBy, ownWriter } from './status/writer.mjs';
import { decide, LOCK_FILE, takeWriteLock, undeliveredOf } from './notify-decisions.mjs';
import { tellHealth } from './health-told.mjs';
import { readSchedule } from '../lib/schedule.mjs';
import { QUESTION, questionIn } from './question-wait.mjs';
import { carriedWaits, newerStops, standingStops, stopWaits } from '../lib/stops.mjs';
import { parse } from './versions.mjs';
import { journalTrains } from './watch/train-follow.mjs';
import { dispatcherCheckout, formatLine, pluginReadings, readComponents, readVersions, systemCheckout, tickAfter } from './watch/rt-version.mjs';
import { activationStop } from './ops/core/components.mjs';
import { pauseKind, upgradeWindowOf } from './status/health-view.mjs';

/** @typedef {Record<string, unknown>} Row */
/** @typedef {{ train: number, state: string, state_at: string | null, arrived_at: string | null, kind: string | null, short_name: string | null, version: string | null, go: string | null, state_check?: ReturnType<typeof stateOf>['state_check'] }} Train */
/** @typedef {{ at?: string, train?: number | null, light?: string | null, reason?: string | null, line?: string | null, ok?: boolean }} TickState */
/** @typedef {{ cars: Row[], reviews: Row[], tests: Row[], costs: Row[], steps: Row[], gates: Row[], handbacks: Row[], roles?: Row[], events?: Row[], inputs: Row[], trains: Row[] }} StatusRows */
/**
 * @typedef {object} State
 * @property {'dispatcher' | 'heartbeat' | 'reader'} by
 * @property {import('./status/writer.mjs').Writer | null} [writer] this copy's release and commit (#1414)
 * @property {string} at
 * @property {string | null} repo
 * @property {string | null} deployment
 * @property {string | null} rowsAt
 * @property {string | null} journalError
 * @property {import('../quality/journal.mjs').Freshness | null} [journalSync] the copy the read took, read right after it (#1336)
 * @property {TickState | null} dispatcher
 * @property {TickState | null} [observed] the signal a move to ready read (plan-digest.mjs OBSERVED_FILE, #2309), never a tick
 * @property {Record<string, any>} beats
 * @property {Record<string, Record<string, unknown>>} lanes
 * @property {(ReturnType<typeof readVersions> & { components?: import('./ops/core/components.mjs').Reading[] | null }) | null} versions
 * @property {string[] | null} closeoutReviewers
 * @property {Record<string, string> | null} [inputs]
 * @property {string | null} [inputsAt] when the station last wrote its train-inputs file
 * @property {string | null} [inputsReadAt] when the station last read its inputs whole (ingest.mjs READ_STAMP)
 * @property {{ rows: StatusRows | null, error: string | null, carried?: boolean }} [status] carried: another writer's newer status, taken whole
 * @property {{ rows: Row[] | null, at: string | null, error: string | null }} [inbox]
 * @property {import('../lib/code-host/remotes.mjs').Templates | null} [urls] the repository's addresses as its host writes them (#2924); null where they could not be read
 * @property {string | null} [productLabel]
 * @property {string | null} [systemName] lib/settings.mjs displayName
 * @property {Record<string, any> | null} [telemetry] quality/telemetry.mjs telemetryStatus, read now
 * @property {Record<string, any> | null} [ledger] the station's ledger reading (ingest.mjs ledgerLine), read now
 * @property {Awaited<ReturnType<typeof localFacts>> | null} [machine] this machine's facts (status/local-facts.mjs), read now
 * @property {ReturnType<typeof import('./question-wait.mjs').questionIn>} [question] the dispatcher's question of its running conductor, read now (#1857)
 * @property {import('./ops/core/components.mjs').Stop | null} [activation] the deployment's failed activation, read now (#2210)
 * @property {'owner' | 'health' | null} [paused] the dispatcher's pause, read now (#2213)
 * @property {import('../lib/stops.mjs').Stop[] | null} [stops] the standing stops of the state folder, read now (#2307)
 * @property {Record<string, any> | null} previous
 */

export const SCHEMA = 3;
export const FILE = 'snapshot.json';
/** ingest.mjs's STATE_FILE, named here so the builder imports no GitHub reader. */
export const INPUTS_FILE = 'train-inputs.json';
/** ingest.mjs's READ_STAMP, likewise. */
export const INPUTS_READ = 'train-inputs.read';
/** ingest.mjs's LEDGER_FILE, likewise. */
export const LEDGER_FILE = 'migration-ledger.json';
/** lib/files.mjs activationFile's name, in the same state folder. */
const ACTIVATION_FILE = 'activation.json';
/** dispatch.sh's pause, in the same state folder (#2213). */
const PAUSED_FILE = 'dispatch-paused.json';
const STORAGE = 'https://storage.googleapis.com';
const OPEN = ['draft', 'ready', 'running'];
const FINISHED = ['arrived', 'closed'];

// A train closed after the next one arrived is still the earlier arrival; the views follow by it.
export const SNAPSHOT_SQL = `SELECT l.train_issue, l.state, l.state_at, l.kind, l.short_name, l.version, a.arrived_at
FROM \`{{project}}.{{dataset}}.trains_latest\` AS l
LEFT JOIN (
  SELECT train_issue, MIN(recorded_at) AS arrived_at FROM \`{{project}}.{{dataset}}.trains\` WHERE state = 'arrived' AND ${ofRepo(null, { raw: true })} GROUP BY train_issue
) AS a USING (train_issue)
WHERE ${ofRepo('l')}`;

/** @param {unknown} error */
const messageOf = (error) => String(/** @type {any} */ (error)?.message ?? error).replace(/\s+/g, ' ').slice(0, 300);
/** @param {unknown} v */
const text = (v) => (v == null || String(v).trim() === '' ? null : String(v).trim());
const say = (/** @type {string} */ line) => process.stderr.write(`== snapshot: ${line}\n`);
/** @template T @param {() => T} read @returns {T | null} */
const soft = (read) => {
  try {
    return read();
  } catch {
    return null;
  }
};
/** @param {Train} a @param {Train} b */
const byStateAt = (a, b) => String(a.state_at ?? '').localeCompare(String(b.state_at ?? '')) || a.train - b.train;

/** @param {Row[]} rows @returns {Train[]} */
function everyTrain(rows) {
  /** @type {Train[]} */
  const all = [];
  for (const r of rows ?? []) {
    const train = Number(r?.train_issue);
    const state = String(r?.state ?? '');
    if (!Number.isInteger(train) || train <= 0 || ![...OPEN, ...FINISHED].includes(state)) continue;
    all.push({ train, state, state_at: bqIso(r.state_at), arrived_at: bqIso(r.arrived_at), kind: text(r.kind), short_name: text(r.short_name), version: text(r.version), go: null });
  }
  return all;
}

/** For the signal's order: a version that does not read orders as none. @param {Row[]} rows */
const ordered = (rows) => everyTrain(rows).map((t) => ({ ...t, version: parse(t.version) ? t.version : null }));

/** The finished train that arrived last is chosen by its first arrival, never its close. @param {Row[]} rows @returns {Train[]} */
export function trainsOf(rows) {
  const all = everyTrain(rows);
  const last = all
    .filter((t) => FINISHED.includes(t.state))
    .sort((a, b) => String(a.arrived_at ?? a.state_at ?? '').localeCompare(String(b.arrived_at ?? b.state_at ?? '')) || a.train - b.train)
    .at(-1);
  return [...all.filter((t) => OPEN.includes(t.state)).sort((a, b) => a.train - b.train), ...(last ? [last] : [])];
}

/** @param {Train[]} trains */
export const queueOf = (trains) => [...trains.filter((t) => t.state === 'running').sort(byStateAt), ...trains.filter((t) => t.state === 'ready').sort(byVersion)].map((t) => t.train);

/** @param {State['lanes']} lanes @param {State['beats']} beats */
function lanesOf(lanes, beats) {
  const out = [];
  for (const train of Object.keys(lanes).map(Number).sort((a, b) => a - b)) {
    /** @type {Map<number, any>} */
    const held = new Map((Array.isArray(beats[train]?.inProgress) ? beats[train].inProgress : []).map((/** @type {any} */ p) => [Number(p?.car), p]));
    for (const [lane, car] of Object.entries(lanes[train] ?? {}).sort(([a], [b]) => Number(a) - Number(b))) {
      if (!(Number(car) > 0)) continue;
      const p = held.get(Number(car));
      out.push({ train, lane: String(lane), car: Number(car), status: text(p?.status), since: text(p?.since) });
    }
  }
  return out;
}

/** @param {State['beats']} beats */
const beatsOf = (beats) =>
  Object.keys(beats)
    .map(Number)
    .sort((a, b) => a - b)
    .map((train) => ({ train, at: text(beats[train]?.at), line: text(beats[train]?.line), done: Number.isInteger(beats[train]?.done) ? beats[train].done : null, total: Number.isInteger(beats[train]?.total) ? beats[train].total : null, account: text(beats[train]?.account) }));

/**
 * Schema 1's signal and last tick: this tick's, else a state move's observation newer than the previous signal (#2309),
 * else the previous snapshot's; an observation never moves last_tick. @param {TickState | null} d @param {string} at
 * @param {Record<string, any> | null} prev @param {TickState | null} [seen]
 */
const tickOf = (d, at, prev, seen = null) => ({
  signal: d && (d.light != null || d.reason != null) ? { at: d.at ?? at, train: d.train ?? null, light: d.light ?? null, reason: d.reason ?? null } : (observedOf(seen, prev?.signal) ?? prev?.signal ?? null),
  lastTick: d ? { at: d.at ?? at, ok: d.ok !== false, line: d.line ?? null } : (prev?.last_tick ?? null),
});

/** @param {TickState | null} seen @param {Record<string, any> | null | undefined} was */
const observedOf = (seen, was) => (typeof seen?.at === 'string' && seen.at > String(was?.at ?? '') ? { at: seen.at, train: seen.train ?? null, light: seen.light ?? null, reason: seen.reason ?? null, observed: true } : null);

/** #1914: where the trains' rows were read, kept with them whatever the status read did. @param {Record<string, any> | null | undefined} sync */
const provenanceOf = (sync) => ({ store: sync?.store === 'sqlite' || sync?.store === 'bigquery' ? sync.store : null, synced_at: text(sync?.synced_at) });

/** No clock, no store, no GitHub; unread rows keep the previous snapshot's trains. @param {{ trains: Row[] } | null} rows @param {State} state */
export function build(rows, state) {
  const prev = state.previous ?? null;
  const from = provenanceOf(rows && !state.status?.carried ? state.journalSync : prev?.journal);
  // Each train's go as the station last wrote it to train_inputs, never inferred from `ready`.
  const trains = (rows ? trainsOf(rows.trains) : Array.isArray(prev?.trains) ? prev.trains : []).map((t) => ({ ...t, go: text(state.inputs?.[`${t.train}|go`]) ?? text(t.go) }));
  const account = beatsOf(state.beats).find((b) => b.account)?.account ?? null;
  const { signal, lastTick } = tickOf(state.dispatcher, state.at, prev, state.observed);
  const one = {
    schema: SCHEMA,
    at: state.at,
    by: state.by,
    writer: state.writer ?? null,
    repo: state.repo,
    deployment: state.deployment,
    journal: rows ? { ok: true, read_at: state.rowsAt, error: null, ...from } : { ok: false, read_at: prev?.journal?.read_at ?? null, error: state.journalError, ...from },
    trains,
    queue: queueOf(trains),
    signal,
    last_tick: lastTick,
    lanes: lanesOf(state.lanes, state.beats),
    beats: beatsOf(state.beats),
    account,
    versions: state.versions ? { ...state.versions, line: formatLine(state.versions, false, { tickAt: lastTick?.at ?? null, now: Date.parse(state.at) }) } : null,
    closeout_reviewers: state.closeoutReviewers ? CLOSEOUT_REVIEWERS.map((name) => ({ name, on: /** @type {string[]} */ (state.closeoutReviewers).includes(name) })) : null,
  };
  // Schema 1's fields stay where they are while their readers move to `status` (#833).
  return { ...one, status: statusOf(rows, state, one) };
}

const TOKENS = Object.freeze(['input', 'cache_write', 'cache_read', 'output'].map((name, i) => [name, LATE_COLUMNS.car_costs[i]]));
const OWED = ['open', 'unread'];
const RULES = ['line', 'step', 'car', 'migration', 'function'];
/** car-result.mjs's stage and kind, named here so the builder imports no reviewer. */
const HANDED_BACK = 'handed_back';
/** #1106: the roles a dispatcher's start asked for, the row's shape beside its reader (rolesOf) so the builder imports no dispatcher. */
export const ROLES_ASKED = 'roles_asked';
const CAR_RESULT = 'car-result';
const MANUAL = 'manual:';
/** The board's GO and ready, kept by the car's issue: train-railgun.mjs momentsSql's stages. */
const MOMENTS = ['status_in_progress', 'status_ready'];
const CLOSEOUT = 'closeout:';
const BLOCKS = 'blocks:';
const GO = 'go:';
const T = (/** @type {string} */ table) => `\`{{project}}.{{dataset}}.${table}\``;
/** @param {unknown} v */
const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
/** @template T @param {T[] | undefined} rows none read is none @param {(r: T) => unknown} key @returns {Map<number, T[]>} */
const byNumber = (rows, key) => {
  const out = new Map();
  for (const r of rows ?? []) {
    const n = Number(key(r));
    if (Number.isInteger(n) && n > 0) out.set(n, [...(out.get(n) ?? []), r]);
  }
  return out;
};

/** Each train's inputs as the journal last had them, the station's own file over them. @param {Row[]} rows @param {Record<string, string> | null | undefined} file */
export function inputsOf(rows, file) {
  /** @type {Map<number, Map<string, { value: string, said_at: string | null }>>} */
  const out = new Map();
  const put = (/** @type {number} */ train, /** @type {string} */ input, /** @type {string} */ value, /** @type {string | null} */ at) => {
    if (!Number.isInteger(train) || train <= 0 || !input) return;
    if (!out.has(train)) out.set(train, new Map());
    const had = out.get(train)?.get(input);
    out.get(train)?.set(input, { value, said_at: had?.value === value ? had.said_at : at });
  };
  for (const r of rows ?? []) if (r?.input != null && r.value != null) put(Number(r.train_issue), String(r.input), String(r.value), bqIso(r.said_at));
  for (const [key, value] of Object.entries(file ?? {})) put(Number(key.slice(0, key.indexOf('|'))), key.slice(key.indexOf('|') + 1), String(value), null);
  return out;
}

/** #2310: a closed train is carried for the week its arrival is congratulated (trains-line.mjs's arrivalsOf). */
const CHEERED_MS = 7 * 24 * 60 * 60_000;

/** Every train the status names: schema 1's, each arrived one, a closed one whose tail is still owed or that arrived this week. @param {Row[]} trainRows @param {ReturnType<typeof inputsOf>} inputs @param {number} [now] */
export function statusTrains(trainRows, inputs, now = Date.now()) {
  const shown = trainsOf(trainRows);
  const week = (/** @type {Train} */ t) => now - Date.parse(String(t.arrived_at)) < CHEERED_MS;
  const owed = everyTrain(trainRows).filter((t) => !shown.some((s) => s.train === t.train) && (t.state === 'arrived' || week(t) || OWED.includes(String(inputs.get(t.train)?.get('manual')?.value))));
  return [...shown, ...owed.sort((a, b) => a.train - b.train)];
}

/** Each kind of row the status reads, for these trains: `SELECT *` where a late column may not be there yet. @param {number[]} trains */
export function statusSql(trains) {
  const list = trains.length ? trains.map(Number).join(', ') : '0';
  const mine = ofRepo(null, { raw: true });
  const prs = `SELECT pr FROM ${T('cars_latest')} WHERE train_issue IN (${list}) AND ${mine}`;
  return {
    cars: `SELECT * FROM ${T('cars_latest')} WHERE train_issue IN (${list}) AND ${mine}`,
    reviews: `SELECT pr, reviewer, round, gate, kept, verified_real, verified_false, changed_read, changed_files FROM ${T('review_runs_latest')} WHERE round IS NOT NULL AND pr IN (${prs}) AND ${mine}`,
    tests: `SELECT run_id, pr, branch, \`commit\`, verdict, started_at, wall_seconds, run_seconds, tests_total, tests_passed, tests_skipped FROM ${T('test_runs_latest')} WHERE (pr IN (${prs}) OR branch IN (SELECT branch FROM ${T('cars_latest')} WHERE train_issue IN (${list}) AND ${mine})) AND NOT IFNULL(coverage_build, FALSE) AND NOT IFNULL(dirty, FALSE) AND ${mine}`,
    costs: `SELECT * FROM ${T('car_costs_latest')} WHERE pr IN (${prs}) AND ${mine}`,
    steps: `SELECT step_id, train_issue, status, title, ts, issue, ordinal, kind, blocks FROM ${T('manual_steps_latest')} WHERE train_issue IN (${list}) AND ${mine}`,
    gates: `SELECT train_issue, car_issue, verdict, reason, waited_s, recorded_at FROM ${T('gate_runs_latest')} WHERE train_issue IN (${list}) AND ${mine}`,
    handbacks: `SELECT event_id, pr, ts, detail FROM ${T('car_events')} WHERE stage = '${HANDED_BACK}' AND pr IN (${prs}) AND ${mine}`,
    roles: `SELECT train_issue, ts, detail FROM ${T('train_events_latest')} WHERE stage = '${ROLES_ASKED}' AND train_issue IN (${list}) AND ${mine}`,
  };
}

/** Every event of these PRs, a branch's run before its PR among them (#907 C9), and every Status move of these car issues, which may come before a PR. @param {number[]} prs @param {number[]} cars */
function eventsSql(prs, cars) {
  const list = (/** @type {number[]} */ xs) => (xs.length ? [...new Set(xs)].join(', ') : '0');
  const details = cars.length ? [...new Set(cars)].map((n) => `'#${n}'`).join(', ') : "''";
  return `SELECT event_id, recorded_at, stage, pr, ts, reviewer, head, detail, link FROM ${T('car_events_latest')} WHERE (pr IN (${list(prs)}) OR (stage IN ('${MOVES.join("', '")}') AND detail IN (${details}))) AND ${ofRepo(null, { raw: true })}`;
}

/** car_events_latest's one row an event, the newest written. @param {Row[]} rows */
const newestEvents = (rows) => [...new Map([...rows].sort((a, b) => String(bqIso(a.recorded_at) ?? '').localeCompare(String(bqIso(b.recorded_at) ?? ''))).map((r) => [String(r.event_id), r])).values()];

/**
 * #994: the one wait a car's newest hand-back makes, or null. Only a hand-back that is not `ready` waits, the car not
 * merged: a refused command its reason when there is one, else the block's words; a refusal on a `ready` hand-back was
 * worked around by the lane and stays on the car.
 * @param {{ at: string | null, status: string | null, block: string | null, refused: string[] } | null} hand
 * @param {string} state @param {number} train @param {number} car
 */
export function waitOfHand(hand, state, train, car) {
  if (!hand || hand.status === 'ready' || state === 'merged') return null;
  if (hand.refused?.length) return { kind: 'refused', train, car, what: hand.refused[0], since: hand.at };
  return hand.status === 'blocked' ? { kind: 'blocked', train, car, what: hand.block ?? 'blocked', since: hand.at } : null;
}

/** The newest hand-back of each PR, from the journal's rows and the inbox's files alike: a GCS inbox keeps a file the journal has (#907 L4). @param {Row[]} rows */
function handBacksOf(rows) {
  /** @type {Map<string, { pr: number, at: string | null, status: string | null, block: string | null, refused: [number, string][] }>} */
  const bases = new Map();
  for (const r of new Map(rows.map((x) => [String(x?.event_id ?? ''), x])).values()) {
    const id = String(r?.event_id ?? '');
    const part = /^(.*):(refused|running):([^:]+)$/.exec(id);
    const base = part ? part[1] : id;
    const b = bases.get(base) ?? { pr: Number(r.pr), at: null, status: null, block: null, refused: [] };
    if (!part) {
      const [status, ...why] = String(r.detail ?? '').split(': ');
      Object.assign(b, { at: bqIso(r.ts), status: text(status), block: text(why.join(': ')) });
    } else if (part[2] === 'refused' && text(r.detail)) b.refused.push([Number(part[3]), /** @type {string} */ (text(r.detail))]);
    bases.set(base, b);
  }
  /** @type {Map<number, { at: string | null, status: string | null, block: string | null, refused: string[] }>} */
  const out = new Map();
  for (const b of [...bases.values()].filter((x) => x.at).sort((x, y) => String(x.at).localeCompare(String(y.at)))) {
    out.set(b.pr, { at: b.at, status: b.status, block: b.block, refused: b.refused.sort((x, y) => x[0] - y[0]).map(([, w]) => w) });
  }
  return out;
}

/** A sum of a column over rows: unknown when there is none, or when any row lacks it, never 0. @param {Row[]} rows @param {string} column */
const sumOf = (rows, column) => (rows.length && rows.every((r) => num(r[column]) != null) ? Math.round(rows.reduce((s, r) => s + Number(num(r[column])), 0) * 1000) / 1000 : null);

/** @param {Row[]} rows */
const costOf = (rows) => ({
  usd: sumOf(rows, 'api_price_usd'),
  review_usd: sumOf(rows, 'review_cost_usd'),
  test_usd: sumOf(rows, 'test_cost_usd'),
  session_usd: sumOf(rows, 'session_cost_usd'),
  human_hours: sumOf(rows, 'human_hours'),
  tokens: Object.fromEntries(TOKENS.map(([name, column]) => [name, sumOf(rows, column)])),
});

/** The longest chain of cars not yet merged, each after the cars it depends on. @param {{ car: number, depends: number[], state: string }[]} cars */
export function criticalPath(cars) {
  const open = new Map(cars.filter((c) => !['merged', 'closed'].includes(c.state)).map((c) => [c.car, c]));
  const chain = chainOf((n) => (open.get(n)?.depends ?? []).filter((d) => open.has(d)));
  return longest([...open.keys()].map(chain));
}

/** @typedef {{ rule: string, what: string, step_id?: string, kind?: string | null, blocks?: string | null }} TailStep */

/** @param {Map<string, { value: string, said_at: string | null }>} got */
function manualInputs(got) {
  /** @type {{ open: TailStep[], done: TailStep[], unread: string[] }} */
  const out = { open: [], done: [], unread: [] };
  for (const [input, { value }] of got) {
    if (!input.startsWith(MANUAL) || value === 'none') continue;
    const rest = input.slice(MANUAL.length);
    const [rule, what] = [rest.slice(0, rest.indexOf(':')), rest.slice(rest.indexOf(':') + 1)];
    if (rule === 'unread') out.unread.push(what);
    else if (value === 'open' || value === 'done') out[value].push({ rule, what });
  }
  return out;
}

/** @param {Row} s manual_steps_latest @returns {TailStep} */
const tailStep = (s) => ({ rule: 'step', what: `${s.step_id} "${s.title ?? s.step_id}"`, step_id: String(s.step_id), kind: text(s.kind), blocks: text(s.blocks) });

/** readManual()'s reading, from the station's inputs and the journal's own steps. @param {Map<string, { value: string, said_at: string | null }>} got @param {Row[]} steps */
export function tailOf(got, steps) {
  const mark = got.get('manual');
  if (!mark) return { state: 'unread', read_at: null, open: [], done: [], unread: [] };
  const out = manualInputs(got);
  // The station's journal unread stays unread: its Manual line was never read, so the tail is never done on our steps alone.
  if (!out.unread.includes('the train issue')) for (const s of steps) (s.status === 'open' ? out.open : out.done).push(tailStep(s));
  const order = (/** @type {{ rule: string, what: string }} */ a, /** @type {{ rule: string, what: string }} */ b) => RULES.indexOf(a.rule) - RULES.indexOf(b.rule) || a.what.localeCompare(b.what);
  out.open.sort(order);
  out.done.sort(order);
  out.unread.sort();
  return { state: out.open.length ? 'open' : out.unread.length ? 'unread' : 'done', read_at: mark.said_at, ...out };
}

/**
 * The row dispatch.mjs writes at each start it makes; a car's own Developer effort line still wins over the developers' for that car.
 * @param {number} train @param {{ conductorModel: string, conductorEffort: string, subagentModel: string, developerEffort: string, developerExecutor?: string, developerModel?: string }} r @param {string} at
 */
export const rolesRow = (train, r, at) => trainEventRow({ train, stage: ROLES_ASKED, key: at, ts: at, detail: ['conductor', r.conductorModel, r.conductorEffort, 'developers', r.developerModel ?? r.subagentModel, r.developerEffort, 'executor', r.developerExecutor ?? 'claude', 'helpers', r.subagentModel].join(' '), source: 'dispatcher', recordedAt: at });

/** A train's newest start's asked-for roles; null with none, or a detail not in rolesRow's ten words or the six from before #2600, which name no executor. @param {Row[] | undefined} rows */
export function rolesOf(rows) {
  const newest = [...(rows ?? [])].sort((a, b) => String(bqIso(a.ts) ?? '').localeCompare(String(bqIso(b.ts) ?? ''))).at(-1);
  const w = String(newest?.detail ?? '').trim().split(/\s+/);
  const named = w.length === 10 && w[6] === 'executor' && w[8] === 'helpers';
  if ((w.length !== 6 && !named) || w[0] !== 'conductor' || w[3] !== 'developers') return null;
  return { at: bqIso(newest?.ts), conductor: { model: w[1], effort: w[2] }, developers: { model: w[4], effort: w[5] }, executor: named ? w[7] : null, helpers: named ? w[9] : null };
}

/** @param {string | null} said */
const numbersOf = (said) => (said == null ? null : said.split(' ').map(Number).filter((n) => Number.isInteger(n) && n > 0));

/**
 * #1111: what only the tracker holds of a ride, as the station last wrote it (ingest.mjs rideValues); each null until read.
 * @param {(input: string) => string | null} value @param {string[]} inputs the train's
 */
function rideFactsOf(value, inputs) {
  const [state, retro] = [value('closeout_state'), value('retrospective')];
  const release = /^(\S+) (heading|none)$/.exec(value('release') ?? '');
  return {
    sub_issues: numbersOf(value('subs')),
    closed_sub_issues: numbersOf(value('subs_closed')),
    closeout_open: state == null ? null : state === 'open',
    retrospective: retro == null ? null : retro === 'yes',
    release: release ? { main: release[1] === 'unreadable' ? null : release[1], heading: release[2] === 'heading' } : null,
    closeout_reviews: reviewsFromInputs(value, inputs),
  };
}

/** The machine's telemetry is read now; its cars' answers need the journal's cars, so an unread journal keeps the previous. @param {boolean} read @param {State} state @param {Record<string, any> | null} prev */
const telemetryOf = (read, state, prev) => (read ? state.telemetry : (prev?.telemetry ?? state.telemetry)) ?? null;

/** @param {Row} r manual_steps_latest @returns {import('./holds.mjs').HeldStep} */
const heldStep = (r) => ({ stepId: String(r.step_id), train: Number(r.train_issue), status: String(r.status), issue: num(r.issue), ordinal: num(r.ordinal), title: text(r.title), kind: text(r.kind) });

/** #1113: its holds by the closer's own rule, from every numbered box the station read. @param {Map<string, { value: string, said_at: string | null }>} got @param {string} state @param {Row[]} steps */
function closeOutOf(got, state, steps) {
  const filed = got.get('closeout')?.value;
  if (filed == null) return { state: 'unread', issue: null, steps: null, boxes: null, holds: null };
  if (!/^#\d+$/.test(filed)) return { state: 'none', issue: null, steps: null, boxes: null, holds: null };
  const strip = [...got].filter(([input, { value }]) => input.startsWith(CLOSEOUT) && value !== 'none').map(([input, { value }]) => [input.slice(CLOSEOUT.length), value]);
  const boxes = boxesOf(got.get('closeout_boxes')?.value);
  const items = closeOutHoldItems({ state, boxes, steps: steps.map(heldStep) });
  return { state: 'filed', issue: Number(filed.slice(1)), steps: Object.fromEntries(strip), boxes, holds: items.map((h) => h.text), hold_items: items };
}

/** The station's `blocks:<issue>` lines of a train, read when its `go` was. @param {Map<string, { value: string, said_at: string | null }>} got */
const blocksOf = (got) => ({ read: got.has('go'), open: [...got].filter(([input, { value }]) => input.startsWith(BLOCKS) && value === 'next train').map(([input, { said_at }]) => ({ issue: Number(input.slice(BLOCKS.length)), since: said_at })) });

/**
 * #1263: the go boxes the station last read, in name order; `go` keeps the issue's. Null with no go read, or one whose boxes
 * the station has not yet written by name. @param {Map<string, { value: string, said_at: string | null }>} got
 */
export function goBoxesOf(got) {
  const said = [...got].filter(([input]) => input.startsWith(GO));
  if (!got.has('go') || (!said.length && /^[x-]+$/.test(String(got.get('go')?.value)))) return null;
  const live = said.filter(([, { value }]) => value !== 'none').map(([input, { value }]) => ({ name: input.slice(GO.length), ticked: value === 'ticked' }));
  return live.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** #1112: the newest Status move as its journal stage, named for no host; null stage: no move recorded. @param {{ status: string | null, updatedAt: string | null } | undefined} seen */
const workflowOf = (seen) => ({ stage: seen?.status ? /** @type {Record<string, string>} */ (STATUS_STAGES)[seen.status] : null, at: seen?.updatedAt ?? null });

/**
 * @typedef {{ state: State, read: StatusRows, got: (n: number) => Map<string, { value: string, said_at: string | null }>,
 *   lanesOfTrain: (n: number) => { lane: any, car: any, status: any, since: any }[], reviews: Map<number, Row[]>,
 *   costs: Map<number, Row[]>, events: Row[], steps: Map<number, Row[]>, gates: Map<number, Row[]>, asked: Map<number, Row[]>,
 *   hands: ReturnType<typeof handBacksOf>, waiting: Record<string, any>[], carCosts: Record<string, any>[], line?: { running: number | null, ready: number | null } }} StatusContext
 */

/** @param {State} state @param {StatusRows | null} read @param {Record<string, any> | null} prev */
function sourcesOf(state, read, prev) {
  const at = (/** @type {string | null | undefined} */ when, /** @type {string | null | undefined} */ error) => ({ ok: !error && when != null, read_at: when ?? null, age_s: when ? Math.max(0, Math.round((Date.parse(state.at) - Date.parse(when)) / 1000)) : null, error: error ?? null });
  return {
    journal: journalSource(state, read ? state.rowsAt : (prev?.sources?.journal?.read_at ?? null), read ? null : journalError(state, prev), read ? (state.journalSync ?? null) : (prev?.sources?.journal ?? null)),
    inputs: { ...at(state.inputsReadAt, inputsError(state)), changed_at: state.inputsAt ?? null },
    inbox: at(state.inbox?.at, state.inbox ? state.inbox.error : 'not read'),
    local: at(state.at, null),
  };
}

/**
 * #1336: age_s is the journal's own age, from its copy's synced_at where a pull made it, never from a read of an old copy.
 * @param {State} state @param {string | null} when @param {string | null} error @param {Record<string, any> | null} sync
 */
function journalSource(state, when, error, sync) {
  const synced = typeof sync?.synced_at === 'string' ? sync.synced_at : null;
  const from = sync?.store === 'bigquery' ? when : (synced ?? when);
  const age = from ? Math.max(0, Math.round((Date.parse(state.at) - Date.parse(from)) / 1000)) : null;
  const store = sync?.store === 'sqlite' || sync?.store === 'bigquery' ? sync.store : null;
  // A read freshness() found stale stays stale, though a long tick's start makes its age short (#1444 C5); a read from
  // BigQuery past a stale copy keeps the copy's synced_at, and its age and staleness are the read's (#1486).
  return { ok: !error && when != null, read_at: when ?? null, age_s: age, error: error ?? null, store, synced_at: synced, stale: sync?.stale === true || (store === 'sqlite' && synced != null && Number(age) * 1000 > staleMs()) };
}

/** @param {State} state */
const inputsError = (state) => (!state.inputsAt ? "no train-inputs file here: the values are the journal's, as the station last wrote them" : state.inputsReadAt ? null : 'no read stamp yet: the station writes one after its next whole read');

/** @param {State} state @param {Record<string, any> | null} prev */
const journalError = (state, prev) => (state.status?.carried ? (prev?.sources?.journal?.error ?? null) : (state.journalError ?? state.status?.error ?? 'not read'));

/** @param {Record<string, any> | null} prev */
const carriedOf = (prev) => ({ trains: prev?.trains ?? [], waiting: prev?.waiting ?? [], costs: prev?.costs ?? { trains: [], cars: [] }, dispatch: prev?.dispatch ?? null });

/** Adds its cars' waits and costs to ctx's. @param {StatusContext} ctx @param {Train} t */
function trainStatus(ctx, t) {
  const r = carsOfTrain(ctx, t);
  const steps = ctx.steps.get(t.train) ?? [];
  const manual = FINISHED.includes(t.state) ? tailOf(r.mine, steps) : null;
  const gate = gateOf(ctx, t.train, r.attached);
  const go = r.value('go') ?? t.go;
  const owner = { train: t.train, state: t.state, queue_stop: stopFromInputs(r.value), go_check: goCheckOf(r.mine, t.train) };
  const boxes = goBoxesOf(r.mine);
  ctx.waiting.push(...ownerWaits(ctx, t, { r, go, boxes, manual, steps, owner }));
  ctx.waiting.push(...parkedWaits(t, r, steps));
  return { ...trainHead(t), go, go_boxes: boxes, lanes: r.lanes, heartbeat: heartbeatOf(ctx.state.beats[t.train]), critical_path: criticalPath(r.list), critical_path_ran: ranPath(r.list), cars: r.list, manual, closeout: closeoutShown(r.mine, t.state, steps), gate, roles: rolesOf(ctx.asked.get(t.train)), ride: r.ride, queue_stop: owner.queue_stop, go_check: owner.go_check };
}

/** A train's input, its `none` a line no longer there (ingest.mjs's changedOf), never a value (#907 C4/L5). @param {Map<string, { value: string, said_at: string | null }>} mine */
const inputValueOf = (mine) => (/** @type {string} */ input) => {
  const v = mine.get(input)?.value;
  return v === 'none' && /^(car|plan):/.test(input) ? null : (v ?? null);
};

/** @param {(input: string) => string | null} value */
const rosterOf = (value) => (value('roster') ?? '').split(' ').map(Number).filter((n) => Number.isInteger(n) && n > 0);

/** The cars a `car:N:` line names. @param {Map<string, { value: string }>} mine */
const namedCars = (mine) => [...mine].filter(([, v]) => v.value !== 'none').map(([k]) => /^car:(\d+):/.exec(k)?.[1]).filter(Boolean).map(Number);

/**
 * The train's cars, each read with its waits and costs added to ctx's, and the test of a car still attached to it.
 * @param {StatusContext} ctx @param {Train} t
 */
function carsOfTrain(ctx, t) {
  const mine = ctx.got(t.train);
  const value = inputValueOf(mine);
  const roster = rosterOf(value);
  const carLines = namedCars(mine);
  const prs = carPrs(ctx.read.cars, t.train);
  const fromRows = prs.map((r) => Number(r.car_issue)).filter((n) => n > 0);
  const lanes = ctx.lanesOfTrain(t.train);
  const ride = rideFactsOf(value, [...mine.keys()]);
  const closed = new Set(ride.closed_sub_issues ?? []);
  const subs = attachedOf(ride.sub_issues, ride.closed_sub_issues);
  const members = membersOf({ roster, named: [...carLines, ...fromRows], subs, state: t.state });
  const attached = (/** @type {number | null} */ car) => car == null || membersOf({ roster, named: [car], subs, state: t.state }).includes(car);
  const list = members.map((car) => carStatus(ctx, { train: t.train, value, roster, lanes, prs, closed }, car));
  return { mine, value, prs, lanes, ride, attached, list };
}

/** The newest gate run of a car still attached, or of the train. @param {StatusContext} ctx @param {number} train @param {(car: number | null) => boolean} attached */
const gateOf = (ctx, train, attached) => (ctx.gates.get(train) ?? []).filter((r) => attached(num(r.car_issue))).map((r) => ({ verdict: String(r.verdict), reason: text(r.reason), car: num(r.car_issue), at: bqIso(r.recorded_at) })).sort((a, b) => String(a.at ?? '').localeCompare(String(b.at ?? ''))).at(-1) ?? null;

/**
 * The go's and the manual tail's waits, a running train's gate waits, then the owner's.
 * @param {StatusContext} ctx @param {Train} t @param {{ r: ReturnType<typeof carsOfTrain>, go: string | null, boxes: ReturnType<typeof goBoxesOf>, manual: ReturnType<typeof tailOf> | null, steps: Row[], owner: Parameters<typeof goWaitOf>[0] }} o
 */
function ownerWaits(ctx, t, { r, go, boxes, manual, steps, owner }) {
  const waits = trainWaits(t, { go, boxes, goSince: r.mine.get('go')?.said_at ?? null, manual, steps, upgrade: goUpgrade(ctx, t) });
  const gates = t.state === 'running' ? gateWaitsOf(ctx.gates.get(t.train) ?? [], t.train, liveCars(r.list)) : [];
  return [...waits, ...gates, ...[goWaitOf(owner)].filter((w) => w != null)];
}

/** The cars neither merged nor closed. @param {Record<string, any>[]} list */
const liveCars = (list) => new Set(list.filter((c) => !['closed', 'merged'].includes(String(c.state))).map((c) => c.car));

/** @param {Row[]} prs @param {number} pr */
const prMerged = (prs, pr) => prs.some((r) => num(r.pr) === pr && r.state === 'MERGED');

/** A parked merge's PR merged: a car's by its diff or its PR row, the release's by its heading. @param {ReturnType<typeof carsOfTrain>} r */
const mergedBy = ({ value, prs, ride }) => (/** @type {number} */ pr, /** @type {number | null} */ car) => (car ? Boolean(diffFromInputs(value, pr)?.mergedAt) || prMerged(prs, pr) : ride.release?.heading === true);

/** The parked merges' waits of the cars still attached. @param {Train} t @param {ReturnType<typeof carsOfTrain>} r @param {Row[]} steps */
function parkedWaits(t, r, steps) {
  const parked = steps.map((s) => ({ step_id: String(s.step_id), status: String(s.status), title: text(s.title), ts: bqIso(s.ts), kind: text(s.kind) }));
  return mergeWaitsOf({ train: t.train, state: t.state, inputs: new Map([...r.mine].map(([k, v]) => [k, v.value])), steps: parked, merged: mergedBy(r) }).filter((w) => r.attached(w.car));
}

/** @param {Train} t */
const trainHead = (t) => ({ train: t.train, state: t.state, state_check: t.state_check ?? null, version: t.version, kind: t.kind, short_name: t.short_name, arrived_at: t.arrived_at });

/** A forming train has no close-out yet. @param {Map<string, any>} mine @param {string} state @param {Row[]} steps */
const closeoutShown = (mine, state, steps) => (state === 'draft' || state === 'ready' ? null : closeOutOf(mine, state, steps));

/**
 * #2213: a pending go's words for train `t`, behind the next dispatch where it is not that one; an Ambulance may pass a red
 * first train at the signal, so it is told behind none. @param {StatusContext} ctx @param {Train} t
 */
function goUpgrade(ctx, t) {
  const line = ctx.line ?? { running: null, ready: null };
  const own = t.kind === 'ambulance' ? { ready: t.train, queued: null } : { ready: line.ready ?? t.train, queued: t.train };
  const w = upgradeWindowOf(ctx.state.versions, { running: line.running, ...own, paused: ctx.state.paused ?? null, activation: failedActivation(ctx.state.activation ?? null, [], ctx.state.versions) });
  return w?.text ?? null;
}

/** #1262: a journal step's own fields beside a wait's `what`, which the notify memory keys on and stays as it was. @param {TailStep} s @param {Row[]} steps */
const stepFields = (s, steps) => (s.step_id == null ? {} : { step_id: s.step_id, step_kind: s.kind ?? null, title: text(steps.find((r) => String(r.step_id) === s.step_id)?.title), blocks: s.blocks ?? null });

/** @param {Row} r manual_steps_latest @param {string | null} since the running state's */
const stopOf = (r, since) => r.status === 'open' && String(bqIso(r.ts) ?? '') >= String(since ?? '') && !MERGE_STEP.test(String(r.title ?? ''));

/**
 * #1981: the go's boxes unticked and in all, Authority left out: it holds the merges, never the start.
 * @param {string | null} go @param {ReturnType<typeof goBoxesOf>} boxes @returns {[number, number]}
 */
function goOpen(go, boxes) {
  const ticks = boxes ? boxes.filter((b) => !isAuthority(b.name)).map((b) => b.ticked) : [...(go ?? '')].map((c) => c !== '-');
  return [ticks.filter((ticked) => !ticked).length, ticks.length];
}

/**
 * #2213: a pending go carries what a release waiting on main means for it, before the owner ticks.
 * @param {Train} t @param {{ go: string | null, boxes: ReturnType<typeof goBoxesOf>, goSince: string | null, manual: ReturnType<typeof tailOf> | null, steps: Row[], upgrade: string | null }} o
 */
function trainWaits(t, { go, boxes, goSince, manual, steps, upgrade }) {
  /** @type {Record<string, any>[]} */
  const waits = [];
  const [open, of] = goOpen(go, boxes);
  if (['draft', 'ready'].includes(t.state) && go?.includes('-') && open) waits.push({ kind: 'go', train: t.train, car: null, what: `${open} of ${of} go boxes unticked`, since: goSince, ...(upgrade ? { upgrade } : {}) });
  if (manual?.state === 'open') for (const s of manual.open) waits.push({ kind: 'manual', train: t.train, car: s.rule === 'car' ? num(s.what.slice(1)) : null, what: `${s.rule}: ${s.what}`, since: manual.read_at, ...stepFields(s, steps) });
  // #2195: a step opened since the train started running is a stop; its groomed tail waits for the arrival, a parked merge for mergeWaitsOf (G2).
  if (t.state === 'running') for (const r of steps.filter((r) => stopOf(r, t.state_at))) {
    const s = tailStep(r);
    waits.push({ kind: 'manual', train: t.train, car: null, what: `${s.rule}: ${s.what}`, since: bqIso(r.ts), ...stepFields(s, steps) });
  }
  return waits;
}

/**
 * #1459 (G3): one gate wait per car still to run whose newest gate run is a WAIT, the train-wide check apart, so one car's GO
 * never ends another's; its `since` is always the episode's start: `waited_s` before its newest run, else the first WAIT after its last other verdict.
 * @param {Row[]} rows gate_runs_latest @param {number} train @param {Set<number>} live the train's cars neither merged nor closed
 */
export function gateWaitsOf(rows, train, live) {
  /** @type {Map<number | null, Row[]>} */
  const runs = new Map();
  for (const r of [...rows].sort((a, b) => String(bqIso(a.recorded_at) ?? '').localeCompare(String(bqIso(b.recorded_at) ?? '')))) {
    const car = num(r.car_issue);
    runs.set(car, String(r.verdict) === 'WAIT' ? [...(runs.get(car) ?? []), r] : []);
  }
  return [...runs].filter(([car, waits]) => waits.length && (car == null || live.has(car))).map(([car, waits]) => {
    const r = /** @type {Row} */ (waits.at(-1));
    const at = bqIso(r.recorded_at);
    const waited = num(r.waited_s);
    const since = at && waited != null ? new Date(Date.parse(at) - waited * 1000).toISOString() : bqIso(waits[0].recorded_at);
    return { kind: 'gate', train, car, what: text(r.reason) ?? 'WAIT', since };
  });
}

/**
 * Adds its wait and cost to ctx's.
 * @param {StatusContext} ctx @param {{ train: number, value: (input: string) => string | null, roster: number[], lanes: { lane: any, car: any }[], prs: Row[], closed: Set<number> }} ride @param {number} car
 */
function carStatus(ctx, { train, value, roster, lanes, prs: ofTrain, closed }, car) {
  const prs = ofTrain.filter((r) => Number(r.car_issue) === car).sort((a, b) => String(bqIso(a.opened_at) ?? '').localeCompare(String(bqIso(b.opened_at) ?? '')));
  const pr = num(prs.at(-1)?.pr);
  const lane = lanes.find((l) => l.car === car)?.lane ?? null;
  const hand = pr == null ? null : (ctx.hands.get(pr) ?? null);
  const runs = testRuns(ctx.read.tests, pr, text(prs.at(-1)?.branch));
  const state = closedByHand(carState({ prs, lane, hand }), closed.has(car));
  // A PR with no cost row yet makes the car's figures unknown, as project-fields.mjs's totals are.
  if (prs.length) ctx.carCosts.push({ train, car, ...costOf(prs.every((p) => ctx.costs.has(Number(p.pr))) ? prs.flatMap((p) => ctx.costs.get(Number(p.pr)) ?? []) : []) });
  // #994: a car waits for the owner only when its newest hand-back stopped it: one wait per car, a refusal its reason when
  // there is one, the block's words otherwise (the grill's G1). A refusal on a `ready` hand-back the lane worked around: it
  // stays on the car (`hand_back.refused`), never a wait or a push.
  const stopped = waitOfHand(hand, state, train, car);
  if (stopped) ctx.waiting.push(stopped);
  const ofCar = (/** @type {Row} */ e) => e.detail === `#${car}`;
  return {
    car,
    place: roster.includes(car) ? roster.indexOf(car) + 1 : null,
    title: value(`plan:${car}:title`),
    depends: (value(`plan:${car}:depends`) ?? '').split(' ').map(Number).filter((n) => n > 0),
    state,
    lane,
    pr,
    opened_at: bqIso(prs.at(-1)?.opened_at),
    first_opened_at: bqIso(prs[0]?.opened_at),
    merged_at: lastMerge(prs),
    review: reviewOf(pr == null ? [] : (ctx.reviews.get(pr) ?? [])),
    tests: runs[0] ? { verdict: runs[0].verdict, at: runs[0].at, total: runs[0].total, passed: runs[0].passed, skipped: runs[0].skipped } : null,
    test_runs: runs,
    events: carEvents(ctx.events, prs.map((p) => num(p.pr)), car),
    moments: ctx.events.filter((e) => MOMENTS.includes(String(e.stage)) && ofCar(e)).map((e) => ({ stage: String(e.stage), at: bqIso(e.ts) })).sort((a, b) => String(a.at ?? '').localeCompare(String(b.at ?? ''))),
    workflow: workflowOf(statusesOf(ctx.events.filter((e) => MOVES.includes(String(e.stage)) && ofCar(e)), [car]).get(car)),
    size: { said: value(`car:${car}:size`), max_code_lines: num(prs.at(-1)?.set_max_code_lines) },
    effort_set: value(`effective:${car}:developer_effort`),
    hand_back: hand,
    diff: diffFromInputs(value, pr),
  };
}

/** #1380: the latest merge of a car's PRs, as v_railgun's MAX(merged_at). @param {Row[]} prs */
export const lastMerge = (prs) => prs.filter((p) => p.state === 'MERGED').map((p) => bqIso(p.merged_at)).filter((v) => v != null).sort().at(-1) ?? null;

/** A car's test runs, newest first; a run before the PR existed is found by its branch, as the status comment finds it. @param {Row[]} tests @param {number | null} pr @param {string | null} branch */
const testRuns = (tests, pr, branch) =>
  tests
    .filter((r) => (pr != null && Number(r.pr) === pr) || (r.pr == null && branch != null && r.branch === branch))
    .map((r) => ({ id: String(r.run_id ?? ''), head: text(r.commit), at: bqIso(r.started_at), seconds: num(r.wall_seconds) ?? num(r.run_seconds), verdict: text(r.verdict), total: num(r.tests_total), passed: num(r.tests_passed), skipped: num(r.tests_skipped) }))
    .sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')));

/** @param {Row[]} reviewed */
const reviewOf = (reviewed) =>
  reviewed.length
    ? { rounds: Math.max(...reviewed.map((r) => num(r.round) ?? 0)), verdicts: reviewed.map((r) => ({ round: num(r.round), reviewer: String(r.reviewer), gate: text(r.gate), kept: num(r.kept), real: num(r.verified_real), false: num(r.verified_false), failed: failureOf(r.gate, { changedRead: r.changed_read, changedFiles: r.changed_files }) })).sort((a, b) => Number(a.round) - Number(b.round) || a.reviewer.localeCompare(b.reviewer)) }
    : null;

/** Every PR's events of the car (#1731: an older PR's filed finding keeps its →#N), its own filing only: a PR that closed two issues once had the other one's recorded. @param {Row[]} events @param {(number | null)[]} prs @param {number} car */
const carEvents = (events, prs, car) =>
  events
    .filter((e) => e.pr != null && prs.includes(Number(e.pr)) && (e.stage !== 'issue_opened' || e.detail === `#${car}`))
    .map((e) => ({ id: String(e.event_id), stage: String(e.stage), at: bqIso(e.ts), pr: num(e.pr), reviewer: text(e.reviewer), head: text(e.head), detail: text(e.detail), link: text(e.link) }))
    .sort((a, b) => String(a.at ?? '').localeCompare(String(b.at ?? '')));

/**
 * Schema 2: one source for every view, named for no host. Unread journal rows keep the previous snapshot's.
 * @param {{ trains: Row[] } | null} rows @param {State} state @param {Record<string, any>} one schema 1's fields, built
 */
function statusOf(rows, state, one) {
  const v = statusViews(rows, state, one);
  return v.read ? readStatus(rows, v) : carriedStatus(v);
}

/** The rows this write read; none where the journal was not read. @param {{ trains: Row[] } | null} rows @param {State} state */
const readOf = (rows, state) => (rows ? (state.status?.rows ?? null) : null);

/**
 * What both paths share: the sources, the telemetry, the ledger and the machine, read now.
 * @param {{ trains: Row[] } | null} rows @param {State} state @param {Record<string, any>} one
 */
function statusViews(rows, state, one) {
  const prev = state.previous?.status ?? null;
  const read = readOf(rows, state);
  const rolesAt = (/** @type {number} */ n) => (read ? rolesOf((read.roles ?? []).filter((r) => Number(r.train_issue) === n)) : prev?.trains?.find((/** @type {any} */ t) => t.train === n)?.roles);
  return { state, one, prev, read, sources: sourcesOf(state, read, prev), telemetry: telemetryOf(Boolean(read), state, prev), ledger: ledgerOf(state.ledger), machine: machineOf(state.machine, one.lanes.map((/** @type {any} */ l) => rolesAt(l.train)?.executor ?? null)), asked: state.question ? [state.question] : [] };
}

/** @param {State} state @param {Record<string, any>} one */
const plainOf = (state, one) => ({ repo: state.repo, deployment: state.deployment, product_label: state.productLabel ?? null, system_name: state.systemName ?? null, ...(state.urls === undefined ? {} : { urls: state.urls }), versions: one.versions });

/** The deployment's fields, with its failed activation and its upgrade window where it has them. @param {State} state @param {Record<string, any>} one @param {Row[]} trains */
function deploymentView(state, one, trains) {
  const stop = failedActivation(state.activation ?? null, trains, one.versions);
  const upgrade = upgradeWindowOf(one.versions, { ...lineOf(trains), paused: state.paused ?? null, activation: stop });
  return { ...plainOf(state, one), ...(stop ? { activation: stop } : {}), ...(upgrade ? { upgrade } : {}) };
}

/** The state folder is read now, whatever the journal: a carried train takes this beat and lanes, never the last read's. @param {Record<string, any>} one @param {number} n */
const lanesOfTrain = (one, n) => one.lanes.filter((/** @type {any} */ l) => l.train === n).map((/** @type {any} */ l) => ({ lane: l.lane, car: l.car, status: l.status, since: l.since }));

/** @param {State} state @param {Record<string, any>} one */
const localBy = (state, one) => (/** @type {any} */ t) => ({ ...t, lanes: lanesOfTrain(one, t.train), heartbeat: heartbeatOf(state.beats[t.train]) });

/** #1323: counted last, from this write's beat, lanes and versions, on both paths. @param {State} state @param {Record<string, any>} one */
const countedBy = (state, one) => {
  const mainVersion = one.versions?.main?.version ?? null;
  return (/** @type {any} */ t) => ({ ...t, progress: progressOf(t, { mainVersion, now: state.at }) });
};

/** The journal unread: the previous snapshot's trains, waits and costs, this write's state. @param {ReturnType<typeof statusViews>} v */
function carriedStatus(v) {
  const { state, one } = v;
  const was = carriedOf(v.prev);
  const waiting = [...was.waiting.filter((/** @type {any} */ w) => w?.kind !== QUESTION).flatMap(carriedWaits(was.trains, waitOfHand)), ...v.asked];
  waiting.push(...stopsOf(state, was.trains, waiting));
  return { generated_at: state.at, deployment: deploymentView(state, one, was.trains), trains: was.trains.map(localBy(state, one)).map(countedBy(state, one)), waiting, costs: was.costs, sources: v.sources, telemetry: v.telemetry, ledger: v.ledger, dispatch: was.dispatch, machine: v.machine, signal: signalOf(one, v.machine, state.paused ?? null) };
}

/**
 * @param {State} state @param {StatusRows} read @param {StatusContext['got']} got @param {{ one: Record<string, any>, asked: any[] }} v
 * @returns {StatusContext}
 */
function statusContext(state, read, got, { one, asked }) {
  const ofPr = (/** @type {Row[]} */ list) => byNumber(list, (r) => r.pr);
  return {
    state,
    read,
    got,
    lanesOfTrain: (n) => lanesOfTrain(one, n),
    reviews: ofPr(read.reviews),
    costs: ofPr(read.costs),
    events: newestEvents(read.events ?? []),
    steps: byNumber(read.steps, (r) => r.train_issue),
    gates: byNumber(read.gates, (r) => r.train_issue),
    asked: byNumber(read.roles, (r) => r.train_issue),
    hands: handBacksOf([...read.handbacks, ...(state.inbox?.rows ?? [])]),
    waiting: [...asked],
    carCosts: [],
    line: { running: null, ready: null },
  };
}

/** A train's cost, the sum of its priced cars' where every one is priced. @param {Record<string, any>[]} carCosts @param {number} train */
function trainCostOf(carCosts, train) {
  const priced = carCosts.filter((c) => c.train === train && c.usd != null);
  const total = (/** @type {string} */ k) => (priced.length && priced.every((c) => c[k] != null) ? Math.round(priced.reduce((s, c) => s + c[k], 0) * 1000) / 1000 : null);
  return { train, usd: total('usd'), review_usd: total('review_usd'), test_usd: total('test_usd'), session_usd: total('session_usd'), human_hours: total('human_hours'), unpriced: carCosts.filter((c) => c.train === train && c.usd == null).map((c) => c.car) };
}

/** The journal read: each train's status, waits and costs. @param {{ trains: Row[] }} rows @param {ReturnType<typeof statusViews>} v */
function readStatus(rows, v) {
  const { state, one, read } = v;
  const inputs = inputsOf(read.inputs, state.inputs);
  const got = (/** @type {number} */ n) => inputs.get(n) ?? new Map();
  const ctx = statusContext(state, read, got, v);
  // #1990: the state shown is the journal's, unless the station saw the State line move after it.
  const listed = statusTrains(read.trains, inputs).map((t) => ({ ...t, ...stateOf(t, got(t.train).get(STATE_LINE), state.inputsReadAt) }));
  ctx.line = lineOf(listed);
  const trains = listed.map((t) => trainStatus(ctx, t));
  const { waiting, carCosts } = ctx;
  waiting.push(...stopsOf(state, trains, waiting));
  const trainCosts = trains.map((t) => trainCostOf(carCosts, t.train));
  const dispatch = dispatchHolds({ trains: ordered(rows.trains), blocksOf: (n) => blocksOf(got(n)), ledger: v.ledger });
  const counted = countedBy(state, one);
  return { generated_at: state.at, deployment: deploymentView(state, one, trains), trains: trains.map((t, i) => counted({ ...t, cost: trainCosts[i] })), waiting, costs: { trains: trainCosts, cars: carCosts }, sources: v.sources, telemetry: v.telemetry, ledger: v.ledger, dispatch, machine: v.machine, signal: signalOf(one, v.machine, state.paused ?? null) };
}

/**
 * #2210: the deployment's failed activation, its train the one it holds back (the running one, else the next ready) or none;
 * one the dispatcher already runs, or with nothing left to activate (not behind main), is stale, but for one left unfinished, which
 * its own end alone clears. @param {import('./ops/core/components.mjs').Stop | null} stop @param {Row[]} trains @param {State['versions']} versions
 */
function failedActivation(stop, trains, versions) {
  const running = versions?.dispatcher?.sha;
  if (!stop) return null;
  if (!stop.unfinished && (versions?.dispatcher?.behind === 0 || (running && stop.sha?.startsWith(running)))) return null;
  return { ...stop, train: firstIn(trains, 'running') ?? readyFirst(trains) };
}

/** #2307: the standing stops' waits, read now and never carried; a stop a hand-back already says is said once (#2518 C9). @param {State} state @param {any[]} trains @param {Record<string, any>[]} have */
const stopsOf = (state, trains, have) => newerStops(stopWaits(state.stops ?? [], trains, firstIn(trains, 'running') ?? readyFirst(trains)), have);

/** @param {Row[]} trains @param {string} state */
const firstIn = (trains, state) => /** @type {any[]} */ (trains).filter((t) => t?.state === state).sort(byVersion)[0]?.train ?? null;
/** @param {Row[]} trains */
const readyFirst = (trains) => firstIn(trains, 'ready');
/** #2213: the running train and the next dispatch, from the states the snapshot shows (#1990), never the journal's alone. @param {Row[]} trains */
const lineOf = (trains) => ({ running: firstIn(trains, 'running'), ready: passable(trains) ? null : readyFirst(trains) });
/** A ready Ambulance behind the first ready train may start past it: the next dispatch is then not known. @param {Row[]} trains */
const passable = (trains) => trains.some((t) => t?.state === 'ready' && t.kind === 'ambulance' && t.train !== readyFirst(trains));

const OUTCOME = /** @type {Record<string, string>} */ ({ '🟢': 'green', '🔴': 'red', '🚑': 'ambulance', idle: 'idle' });
const ID = '(?:G|A[23]|[1-6])';
const FIRST_UNMET = new RegExp(`^red: (${ID})\\. (.*?)(?=; ${ID}\\. |; the Ambulance |; it starts when |$)`);
const UNREAD = /could not be read|cannot be read|cannot be checked|cannot be ruled out|unreadable|nothing readable/;
/** #1731: a condition 1 or 2 that names a train's own line (the signal's own wording), never a train ahead to wait for. */
const OWN_LINE = /says ready, but its |has no readable \*\*Version:\*\* line/;
const SILENT_GRACE_MS = 5 * 60_000;
const HELD_TAIL = ', a manual tail of #';
/** #1765 C4: the signal's note after the gate's reason, never the gate's own window. */
const IGNORED_NOTE = ' (the weekly window is ignored for ';
/** #1645 S1, #1657: the train of `#17, #18, a manual tail of #16`, never the migrations' "no open manual tail of #N"; plain string tests, no backtracking. @param {string} said */
function heldTailOf(said) {
  const at = said.indexOf(HELD_TAIL);
  if (at < 0 || !said.slice(0, at).split(', ').every((step) => /^#\d+$/.test(step))) return null;
  return Number(/^\d+/.exec(said.slice(at + HELD_TAIL.length))?.[0]) || null;
}

/** #1645 C1: a gate asked on another account than the cache's has no reset here; #1765 C3: gate.sh's own `, account X` first. @param {string} said @param {string} window @param {Record<string, any> | null} windows */
const windowOf = (said, window, windows) => {
  const account = /, account ([^\s,;)]+)/.exec(said)?.[1] ?? /\bon its Claude account (\S+) says\b/.exec(said)?.[1];
  return account != null && account !== windows?.account ? null : (windows?.[window === 'weekly' ? 'seven_day' : 'five_hour']?.resets_at ?? null);
};

/**
 * #1645: the first unmet condition, in the signal's own order, from the reason its line gave the dispatcher: what it
 * names, and a window's reset from the gate's cache; null when every condition holds.
 * @param {string | null | undefined} reason @param {Record<string, any> | null} windows
 */
export function firstUnmet(reason, windows) {
  const m = FIRST_UNMET.exec(String(reason ?? ''));
  if (!m) return null;
  const [, id, said] = m;
  const first = (/** @type {string} */ kind, /** @type {RegExp | null} */ named = /#(\d+)/) => ({ id, kind, issue: (named && Number(named.exec(said)?.[1])) || null, until: null, text: said.slice(0, 300) });
  const held = id === '5' ? heldTailOf(said) : null;
  if (held) return { ...first('tail', null), issue: held };
  if (UNREAD.test(said)) return first('unread', null);
  if (id === 'G') return first('go', null);
  if (id === '1' || id === '2') return OWN_LINE.test(said.split('; ')[0]) ? first('other', null) : first('after');
  if (id === '3') return first('blocks_trains');
  if (id === '4') return first('depends');
  if (id === '5') return first('migrations', null);
  const window = /\b(5-hour|weekly) window\b/.exec(said.split(IGNORED_NOTE)[0])?.[1];
  if (id === '6' && window) return { ...first('window', null), until: windowOf(said, window, windows) };
  return first(id === '6' ? 'gate' : 'other', null);
}

/** #2309: an observation newer than the last tick, or before any, while the dispatcher is not paused. @param {Record<string, any> | null | undefined} signal @param {string | null} tick @param {State['paused']} paused */
const observedNow = (signal, tick, paused) => !paused && signal?.observed === true && typeof signal.at === 'string' && (!tick || signal.at > tick);

/** The next two scheduled ticks after `tick`; none without one. @param {number[] | null} minutes @param {string | null} tick */
function ticksAfter(minutes, tick) {
  const next = tick ? tickAfter(minutes, Date.parse(tick)) : null;
  return [next, next == null ? null : tickAfter(minutes, next)];
}

/**
 * #1645: the signal as the last tick read it, beside that tick and the schedule's next; #2309: or a state move's
 * observation newer than that tick, before any tick too, unless the dispatcher is paused; null with neither. @param {Record<string, any>} one schema 1's fields
 * @param {Record<string, any> | null} machine @param {State['paused']} [paused]
 */
function signalOf(one, machine, paused = null) {
  const tick = text(one.last_tick?.at);
  const observed = observedNow(one.signal, tick, paused);
  if (!tick && !observed) return null;
  const [next, after] = ticksAfter(one.versions?.dispatcher?.minutes ?? null, tick);
  const outcome = OUTCOME[one.signal?.light] ?? 'unread';
  return {
    at: one.signal?.at ?? null,
    outcome,
    train: one.signal?.train ?? null,
    first: outcome === 'red' ? firstUnmet(one.signal.reason, machine?.windows ?? null) : null,
    last_tick: tick,
    next_tick: next == null ? null : new Date(next).toISOString(),
    silent_after: after == null ? null : new Date(after + SILENT_GRACE_MS).toISOString(),
    ...(observed ? { observed: true } : {}),
  };
}

const crontabText = () => soft(() => readSchedule({ home: os.homedir(), crontab: 'crontab' })) ?? '';

/** @param {{ trains: Row[] } | null} rows */
export const localVersions = (rows) => readVersions({ root: REPO_ROOT, crontabText: crontabText(), deployment: deploymentOf() ?? null, reading: rows ? { ok: true, trains: journalTrains(rows.trains) } : null });

/** Never throws: versions not read are null, components not read null beside them. @param {() => ReturnType<typeof readVersions> | null} read @param {typeof localComponents | undefined} more @param {string} dir */
async function versionsOf(read, more, dir) {
  const v = soft(read);
  return v && { ...v, components: await Promise.resolve().then(() => (more ?? localComponents)(v, dir)).catch(() => null) };
}

/** #1865: what each component runs, beside the versions it is judged against. @param {ReturnType<typeof readVersions>} v @param {string} dir */
const localComponents = (v, dir) => {
  const deployment = deploymentOf() ?? null;
  return readComponents({ rt: v.rt, system: systemCheckout(), wt: dispatcherCheckout(crontabText(), deployment), dir, home: os.homedir(), deployment, host: () => hostReadings() });
};

/** #1951: a project-scope install names the primary checkout, never the dispatcher's worktree the snapshot runs from. @param {string} [root] @param {Omit<Parameters<typeof pluginReadings>[0], 'root'>} [o] */
export const hostReadings = (root = REPO_ROOT, o = {}) => pluginReadings({ ...o, root: primaryCheckout(root) ?? root });

/**
 * The unclaimed hand-back files' rows: a lane's result before the station appends it. A file that cannot be read throws, so
 * the inbox reads unread and a block it may hold is never cleared (#1000 C4); one claimed meanwhile, or not JSON, is passed over.
 * @param {{ box?: () => import('../lib/inbox.mjs').Inbox }} [o] @returns {Promise<Row[]>}
 */
export async function readInbox({ box = () => openInbox() } = {}) {
  const inbox = box();
  /** @type {Row[]} */
  const rows = [];
  for (const name of (await inbox.list()).filter((n) => n.startsWith(`${CAR_RESULT}.`))) {
    let file;
    try {
      file = /** @type {any} */ (await inbox.read(name));
    } catch (error) {
      if (error instanceof NotJson) continue;
      throw error;
    }
    if (file?.kind === CAR_RESULT && Array.isArray(file.rows?.car_events)) rows.push(...file.rows.car_events.filter((/** @type {Row} */ r) => r?.stage === HANDED_BACK));
  }
  return rows;
}

/** @param {(sql: import('../quality/journal.mjs').Sql) => Promise<Row[]>} queryImpl @param {Row[]} trainRows @returns {Promise<StatusRows>} */
async function statusRows(queryImpl, trainRows) {
  const all = ordered(trainRows);
  // #1113: a forming train's previous one, for its Blocks lines, even closed and off the road.
  const before = all.filter((t) => ['draft', 'ready'].includes(t.state)).map((c) => previousTrain(all, c)).filter((t) => t != null);
  const first = [...new Set([...trainsOf(trainRows), ...all.filter((t) => t.state === 'arrived'), ...before].map((t) => t.train))];
  const manual = await queryImpl(trainInputsSql(first, { alsoManual: true }));
  if (!Array.isArray(manual)) throw new Error('the journal gave no rows');
  const named = statusTrains(trainRows, inputsOf(manual, null)).map((t) => t.train);
  // A closed train found by its owed tail alone has its roster and close-out read too (#907 C5).
  const extra = named.filter((n) => !first.includes(n));
  const theirs = extra.length ? await queryImpl(trainInputsSql(extra)) : [];
  const sql = statusSql(named);
  const got = await Promise.all(Object.values(sql).map((q) => queryImpl(q)));
  if (![theirs, ...got].every(Array.isArray)) throw new Error('the journal gave no rows');
  const inputs = [...manual.filter((r) => !extra.includes(Number(r.train_issue))), ...theirs.filter((r) => extra.includes(Number(r.train_issue)))];
  const read = /** @type {StatusRows} */ ({ ...Object.fromEntries(Object.keys(sql).map((k, i) => [k, got[i]])), inputs, trains: trainRows });
  // GO and ready of every car the plan names, a car with no PR yet among them (#907 C10).
  const planned = inputs.filter((r) => r.input === 'roster' && named.includes(Number(r.train_issue))).flatMap((r) => String(r.value).split(' ').map(Number));
  const events = await queryImpl(eventsSql(read.cars.map((r) => Number(r.pr)).filter((n) => n > 0), [...planned, ...read.cars.map((r) => Number(r.car_issue))].filter((n) => Number.isInteger(n) && n > 0)));
  if (!Array.isArray(events)) throw new Error('the journal gave no rows');
  return { ...read, events };
}

/** @param {string} file */
const changedAt = (file) => {
  const ms = fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs;
  return ms == null ? null : new Date(ms).toISOString();
};

/** @param {string} file */
const stampOf = (file) => {
  const ms = Date.parse(fs.readFileSync(file, 'utf8').trim());
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};

/**
 * The journal's trains, then the status rows: an error before the trains is the journal's, after them the status's.
 * @param {(sql: import('../quality/journal.mjs').Sql) => Promise<Row[]>} queryImpl @param {() => Date} now @param {(store: import('../quality/journal.mjs').Store) => import('../quality/journal.mjs').Freshness} [freshnessImpl]
 */
async function readJournal(queryImpl, now, freshnessImpl = (store) => freshness({ store, now: () => now().getTime() })) {
  /** @param {import('../quality/journal.mjs').Store} store */
  const once = async (store) => {
    // #1914: sampled before the rows, so a pull while they are read never makes them look newer than they are.
    const journalSync = soft(() => freshnessImpl(store));
    const got = await queryImpl(SNAPSHOT_SQL);
    if (!Array.isArray(got)) throw new Error('the journal gave no rows');
    const read = { rows: { trains: got }, rowsAt: now().toISOString(), journalError: null, journalSync };
    try {
      return { ...read, status: { rows: await statusRows(queryImpl, got), error: null } };
    } catch (error) {
      return { ...read, status: { rows: null, error: messageOf(error) } };
    }
  };
  try {
    return await onOneStore(once);
  } catch (error) {
    return { rows: null, rowsAt: null, journalError: messageOf(error), journalSync: null, status: { rows: null, error: 'the journal was not read' } };
  }
}

/** @param {{ trains: Row[] } | null} rows @param {any} previous @returns {Row[]} */
const knownTrains = (rows, previous) => rows?.trains ?? (Array.isArray(previous?.trains) ? previous.trains : []).map((/** @type {any} */ t) => ({ ...t, train_issue: t?.train }));

/**
 * The beat and lanes files and the machine's facts of the trains running in `rows`, and of `train`.
 * @param {Row[]} rows @param {{ train: number | null, dir: string, lockDir?: string, machineImpl: typeof localFacts, where: { deployment?: string | null } | null, now: () => Date }} o
 */
async function localOf(rows, { train, dir, lockDir, machineImpl, where, now }) {
  const deployment = where?.deployment ?? null;
  const trains = [...new Set([...rows.filter((r) => r?.state === 'running').map((r) => r.train_issue), train].map(Number))].filter((n) => Number.isInteger(n) && n > 0);
  const filesOf = (/** @type {(n: number, dir: string) => string} */ fileOf) => Object.fromEntries(trains.map((n) => [n, readJson(fileOf(n, dir), null)]).filter(([, v]) => v && typeof v === 'object' && !Array.isArray(v)));
  const machine = await Promise.resolve().then(() => machineImpl({ trains, dir, lockDir: lockDir || process.env.DISPATCH_STATE_DIR || dir, deployment, now: now() })).catch(() => null);
  return { beats: filesOf(heartbeatFile), lanes: filesOf(lanesFile), machine };
}

/** @param {() => Promise<Row[]>} inboxImpl @param {() => Date} now @returns {Promise<State['inbox']>} */
async function inboxOf(inboxImpl, now) {
  try {
    return { rows: await inboxImpl(), at: now().toISOString(), error: null };
  } catch (error) {
    return { rows: null, at: null, error: messageOf(error) };
  }
}

/**
 * Never throws: a part that cannot be read is null.
 * @param {{ by: State['by'], tick?: TickState | null, train?: number | null, dir?: string, token?: () => string, fetchImpl?: typeof fetch,
 *   queryImpl?: (sql: import('../quality/journal.mjs').Sql) => Promise<Row[]>, now?: () => Date, versionsImpl?: typeof localVersions, componentsImpl?: typeof localComponents,
 *   closeoutImpl?: () => string[] | null, cfg?: () => { repo: string, deployment: string | null, systemName?: string, repoName?: string } & Partial<Parameters<typeof productRepo>[0]>, inboxImpl?: () => Promise<Row[]>,
 *   labelImpl?: () => string | null, telemetryImpl?: (cars: Row[]) => Record<string, any>, machineImpl?: (o: Parameters<typeof localFacts>[0]) => ReturnType<typeof localFacts>, freshnessImpl?: () => import('../quality/journal.mjs').Freshness, dispatchDir?: string }} o  dispatchDir: the dispatcher's own files (#1857 C3)
 * @returns {Promise<{ rows: { trains: Row[] } | null, state: State }>}
 */
export async function gather({ by, tick = null, train = null, dir = stateDir(), token = journalToken, fetchImpl = fetch, queryImpl = (sql) => withToken(token, (t) => query(sql, { token: t, fetchImpl })), now = () => new Date(), versionsImpl = localVersions, componentsImpl, closeoutImpl = () => closeoutReviewerList(loadSettings().get('closeoutReviewers')), cfg = config, inboxImpl = () => readInbox(), labelImpl = () => productLabel(), telemetryImpl = (cars) => telemetryStatus({ cars, now: now() }), machineImpl = localFacts, freshnessImpl, dispatchDir }) {
  const { rows, rowsAt, journalError, journalSync, status } = await readJournal(queryImpl, now, freshnessImpl);
  const inbox = await inboxOf(inboxImpl, now);
  // Read after the slow query: a tick that wrote meanwhile is the snapshot a heartbeat carries forward.
  const previous = readJson(path.join(dir, FILE), null);
  const known = knownTrains(rows, previous);
  const c = soft(cfg);
  const { beats, lanes, machine } = await localOf(known, { train, dir, lockDir: dispatchDir, machineImpl, where: c, now });
  const versions = await versionsOf(() => versionsImpl({ trains: known }), componentsImpl, dir);
  return {
    rows,
    state: { by, at: tick?.at ?? now().toISOString(), repo: c?.repo ?? null, deployment: c?.deployment ?? null, rowsAt, journalError, journalSync, dispatcher: tick, beats, lanes, versions, closeoutReviewers: soft(closeoutImpl), inputs: readJson(path.join(dir, INPUTS_FILE), null), ledger: readJson(path.join(dir, LEDGER_FILE), null), observed: readJson(path.join(dir, OBSERVED_FILE), null), inputsAt: soft(() => changedAt(path.join(dir, INPUTS_FILE))), inputsReadAt: soft(() => stampOf(path.join(dir, INPUTS_READ))), status, inbox, productLabel: soft(labelImpl), systemName: soft(() => displayName(namesOf(cfg))), urls: soft(() => (c?.codeHost ? templatesOf(productRepo(/** @type {Parameters<typeof productRepo>[0]} */ (c))) : undefined)), telemetry: soft(() => telemetryImpl(status.rows?.cars ?? [])), machine, question: soft(() => questionIn(dispatchDir || process.env.DISPATCH_STATE_DIR || dir)), activation: activationStop(readJson(path.join(dir, ACTIVATION_FILE), null)), paused: soft(() => pauseKind(fs.existsSync(path.join(dir, PAUSED_FILE)), readJson(path.join(dir, PAUSED_FILE), null))), stops: soft(() => standingStops(dir)), previous },
  };
}

/** Null for a folder inbox. @param {{ env?: NodeJS.ProcessEnv, reportsBucket?: () => string }} [o] */
export function remoteOf({ env = process.env, reportsBucket = () => config().reportsBucket } = {}) {
  const settings = loadSettings({ env });
  const spec = inboxSpec(settings.get('inbox'));
  if (spec?.transport !== 'gcs') return null;
  return { bucket: spec.bucket ?? reportsBucket(), name: `snapshot/${settings.get('deployment') ?? FIRST}/${FILE}` };
}

/**
 * Never throws: what was not written is in `errors`.
 * @param {ReturnType<typeof build>} snapshot
 * @param {{ dir?: string, env?: NodeJS.ProcessEnv, token?: () => string, fetchImpl?: typeof fetch, reportsBucket?: () => string }} [o]
 */
async function write(snapshot, { dir = stateDir(), env = process.env, token = gcloudToken, fetchImpl = fetch, reportsBucket } = {}) {
  const body = `${JSON.stringify(snapshot)}\n`;
  const out = { local: /** @type {string | null} */ (null), remote: /** @type {string | null} */ (null), errors: /** @type {string[]} */ ([]) };
  try {
    await folderTransport(dir).write(FILE, body);
    out.local = path.join(dir, FILE);
  } catch (error) {
    out.errors.push(`${path.join(dir, FILE)} (${messageOf(error)})`);
  }
  try {
    const where = remoteOf({ env, reportsBucket });
    if (where) {
      const { call, fail } = storageCalls({ token, fetchImpl });
      const res = await call(`${STORAGE}/upload/storage/v1/b/${encodeURIComponent(where.bucket)}/o?uploadType=media&name=${encodeURIComponent(where.name)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
      if (!res.ok) await fail(res, `replacing gs://${where.bucket}/${where.name}`);
      out.remote = `gs://${where.bucket}/${where.name}`;
    }
  } catch (error) {
    out.errors.push(`the bucket's copy (${messageOf(error)})`);
  }
  return out;
}

/** #1914: a pulled copy holds nothing written after its synced_at, however late it is read. @param {Record<string, any> | null | undefined} sync @param {string | null | undefined} readAt */
const asOf = (sync, readAt) => {
  const at = Date.parse(String(readAt ?? ''));
  const synced = sync?.store === 'sqlite' ? Date.parse(String(sync.synced_at ?? '')) : NaN;
  return synced < at ? synced : at;
};

/**
 * Another writer's rename since gather read `previous` is what this event carries forward, and so is any snapshot whose
 * trains, read or retained, are newer than the copy this event read (#1914).
 * @param {{ trains: Row[] } | null} rows
 * @param {State} state
 * @param {Record<string, any> | null} current
 * @returns {[{ trains: Row[] } | null, State]}
 */
export function settle(rows, state, current) {
  const same = JSON.stringify(current) === JSON.stringify(state.previous);
  if (same && !rows) return [rows, state];
  const next = same ? state : { ...state, previous: current };
  const theirs = (current?.journal?.ok === true || rows) && Array.isArray(current?.trains) ? text(current?.journal?.read_at) : null;
  if (!theirs || (rows && asOf(current?.journal, theirs) <= asOf(state.journalSync, state.rowsAt))) return [rows, next];
  // The versions line and the status come with the trains they were read from (#907 C6/L3).
  return [{ trains: current?.trains.map((/** @type {any} */ t) => ({ ...t, train_issue: t?.train })) }, { ...next, rowsAt: theirs, journalError: null, versions: current?.versions ?? next.versions, status: { rows: null, error: null, carried: true } }];
}

/** @typedef {Omit<Parameters<typeof tellHealth>[0], 'dir'> | false} Tell */

/**
 * #1273: on a tick's write (the dispatcher's, the heartbeat's) into the deployment's own state folder, never a reader's,
 * which a person waits for; a `tell` given decides, false never.
 * @param {string} dir @param {{ by: State['by'], tell: Tell | undefined, hold: () => void, warn: (line: string) => void }} o
 */
async function tellOn(dir, { by, tell, hold, warn }) {
  if (!(tell ?? (by !== 'reader' && soft(() => path.resolve(dir) === path.resolve(stateDir()))))) return;
  try {
    await tellHealth({ dir, ...(tell || {}), hold });
  } catch (error) {
    warn(`no health finding told (${messageOf(error)})`);
  }
}

/**
 * Under the write lock: the snapshot written, then the pushes decided and the health told on a local write.
 * @param {ReturnType<typeof build>} snapshot @param {State} state
 * @param {Parameters<typeof write>[1] & { dir: string, by: State['by'], warn: (line: string) => void, send?: (message: string) => boolean | null, tell?: Tell, hold: () => void, now?: () => Date }} o
 */
async function publish(snapshot, state, { warn, send, tell, hold, ...o }) {
  const wrong = validateSnapshot(snapshot);
  if (wrong.length) warn(`written though it breaks its schema: ${wrong.slice(0, 3).join('; ')}`);
  const out = await write(snapshot, o);
  if (state.journalError) warn(`the journal was not read (${state.journalError}); its trains are the previous snapshot's`);
  else if (state.status?.error) warn(`the status rows were not read (${state.status.error}); they are the previous snapshot's`);
  for (const e of out.errors) warn(`not written: ${e}`);
  if (!out.local) return out;
  try {
    const told = decide(snapshot, { dir: o.dir, hold, ...(send ? { send } : {}), ...(o.now ? { now: o.now } : {}) });
    if (told.failed.length) warn(`${told.failed.length} push(es) of what waits for the owner not delivered: sent again at the next write`);
  } catch (error) {
    warn(`no push decided (${messageOf(error)})`);
  }
  await tellOn(o.dir, { by: o.by, tell, hold, warn });
  return out;
}

/**
 * #2195: the heartbeat's write says each push not delivered, decided now or before, until a send succeeds; #2265: its own train's alone.
 * @param {{ by: State['by'], train?: number | null, dir?: string, beatSay?: (line: string) => void }} o
 */
function sayUndelivered({ by, train, dir = stateDir(), beatSay = (line) => console.log(line) }) {
  if (by === 'heartbeat') for (const line of soft(() => undeliveredOf(dir, train ?? null)) ?? []) beatSay(line);
}

/**
 * Never throws. #836: the dispatcher's, the heartbeat's and the reader's writes publish and decide the pushes one at a time.
 * #1414: only under a lock genuinely taken, never over a newer writer's snapshot, never a reader's from a copy behind its deployment.
 * @param {Parameters<typeof gather>[0] & Parameters<typeof write>[1] & { warn?: (line: string) => void, beatSay?: (line: string) => void, send?: (message: string) => boolean | null, lockWaitMs?: number, tell?: Tell, behindImpl?: (dir: string) => string | null, writerImpl?: () => import('./status/writer.mjs').Writer }} o
 * @returns {Promise<{ local: string | null, remote: string | null, errors: string[], skipped?: string }>}
 */
export async function writeSnapshot({ warn = say, send, lockWaitMs, tell, behindImpl = behindActivated, ...o }) {
  let unlock = null;
  const skip = (/** @type {string} */ why, /** @type {string[]} */ errors = []) => (warn(why), { local: null, remote: null, errors, skipped: why });
  try {
    const dir = o.dir ?? stateDir();
    const behind = o.by === 'reader' ? soft(() => behindImpl(dir)) : null;
    if (behind) return skip(behind, [behind]);
    const writer = soft(o.writerImpl ?? ownWriter);
    const heldOver = (/** @type {any} */ doc) => heldBy(doc, { schema: SCHEMA, writer, now: (o.now ?? (() => new Date()))().getTime() });
    // #1414: asked before the journal's read too, so a held writer spends no query; the answer under the lock decides.
    const early = heldOver(readJson(path.join(dir, FILE), null));
    if (early) return skip(early);
    const { rows, state: gathered } = await gather(o);
    const state = { ...gathered, writer };
    unlock = await takeWriteLock(dir, lockWaitMs == null ? {} : { waitMs: lockWaitMs });
    if (!unlock) {
      const why = `${path.join(dir, LOCK_FILE)} was not taken (another writer held it too long, or the folder cannot be written): nothing written, the next write publishes`;
      return skip(why, [why]);
    }
    const current = readJson(path.join(dir, FILE), null);
    const held = heldOver(current);
    if (held) return skip(held);
    const [kept, settled] = settle(rows, state, current);
    // #1914: carried trains take the local facts of the trains they say are running, never this read's.
    const local = settled.status?.carried && kept ? await localOf(kept.trains, { train: o.train ?? null, dir, lockDir: o.dispatchDir, machineImpl: o.machineImpl ?? localFacts, where: settled, now: o.now ?? (() => new Date()) }) : null;
    return await publish(build(kept, local ? { ...settled, ...local } : settled), state, { ...o, dir, warn, send, tell, hold: unlock.hold });
  } catch (error) {
    warn(`not written (${messageOf(error)}); nothing else is affected`);
    return { local: null, remote: null, errors: [messageOf(error)] };
  } finally {
    unlock?.();
    sayUndelivered(o);
  }
}

if (isMainModule(import.meta.url)) {
  const args = process.argv.slice(2).join(' ');
  if (args !== '--now' && args !== '--now --fresh') {
    process.stderr.write('usage: node rational-trains/train/snapshot.mjs --now [--fresh]\n');
    process.exit(2);
  }
  // #1846: --fresh reads a move just written where it was written, never from a local copy pulled before it.
  if (args === '--now --fresh') holdBigQuery();
  const out = await writeSnapshot({ by: 'reader' });
  if (out.local) console.log(`== snapshot: ${out.local}${out.remote ? ` and ${out.remote}` : ''}`);
  process.exitCode = out.local || (out.skipped && !out.errors.length) ? 0 : 1;
}
