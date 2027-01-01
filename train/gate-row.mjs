#!/usr/bin/env node
// @ts-check
// node rational-trains/train/gate-row.mjs --verdict GO|WAIT|STOP --exit N [--reason ...] [--train T --car N --lane k] ...
// One gate_runs row per gate.sh run, written after its verdict: the journal records the decision, never makes it. Exit
// always 0; a failed write is one stderr warning. The one read is the push's memory, after the verdict.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { isMain } from '../lib/main.mjs';
import { journalWrite, levelOf, NO_TOPIC, notify, pushEnv, repoEnv } from './notify.mjs';
import { loadSettings } from '../lib/settings.mjs';
import { deploymentOf, stateDir } from '../lib/files.mjs';
import { gcloudToken, ofRepo, query as journalQuery } from '../quality/journal.mjs';
import { lateRefused, qualityOff, record } from '../quality/record.mjs';
import { bqMs, utcMinute } from '../lib/time.mjs';

const WAIT_FORGET_MS = 24 * 3600_000;
/** gate.sh's 75 s, each part bounded here: the push's memory, the row (record()'s own request), the notice's two writes and the push. */
export const BUDGET_MS = Object.freeze({ memory: 15_000, row: 20_000, notice: 8_000, push: 20_000 });
/** The checks a gate STOP names, each one word in the journal and fields.json's gate_<check> code (#956 G13). */
export const STOP_CHECKS = Object.freeze(['reserves', 'reviewers', 'load', 'account', 'settings']);

/** @param {unknown} v */
const num = (v) => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
/** @param {unknown} v */
const int = (v) => {
  const n = num(v);
  return n == null ? null : Math.trunc(n);
};
/** @param {unknown} v */
const when = (v) => {
  if (v == null || v === '' || v === '?') return null;
  const ms = Date.parse(String(v));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};
/** @param {unknown} v @param {number} max */
const text = (v, max = 300) => (v == null || String(v).trim() === '' ? null : String(v).trim().slice(0, max));

/** @param {{ note?: string | null, stoodIn?: boolean, pct?: string | null }} o @returns {{ from: string, age_s: number | null }} */
export function usageFrom({ note = '', stoodIn = false, pct = null }) {
  if (stoodIn) return { from: 'test', age_s: null };
  if (pct === '?' || pct == null || pct === '') return { from: 'unreadable', age_s: null };
  const n = String(note ?? '');
  const shared = n.match(/^read (\d+) s ago/);
  if (shared) return { from: 'shared', age_s: Number(shared[1]) };
  const stale = n.match(/^from the cache, (\d+) min old/);
  if (stale) return { from: 'stale', age_s: Number(stale[1]) * 60 };
  return { from: 'live', age_s: 0 };
}

/**
 * Pure: the caller reads and writes the file.
 * @param {Record<string, string>} waits
 * @param {{ key: string, verdict: string, nowMs: number }} o
 * @returns {{ waited_s: number, waits: Record<string, string> }}
 */
export function waitedSeconds(waits, { key, verdict, nowMs }) {
  const next = { ...waits };
  for (const [k, at] of Object.entries(next)) if (!(nowMs - Date.parse(at) < WAIT_FORGET_MS)) delete next[k];
  const since = next[key] ? Date.parse(next[key]) : null;
  const waited = since == null ? 0 : Math.max(0, Math.round((nowMs - since) / 1000));
  if (verdict === 'GO') delete next[key];
  else if (since == null) next[key] = new Date(nowMs).toISOString();
  return { waited_s: waited, waits: next };
}

/** Throws the loader's error for a deployment's name it refuses. @param {NodeJS.ProcessEnv} env */
export const waitsDir = (env) => env.GATE_WAITS_DIR || path.join(stateDir(env.HOME || os.homedir(), deploymentOf(env)), 'gate-waits');

/** @param {string} key */
const fileOf = (key) => String(key).replace(/[^A-Za-z0-9_-]/g, '-');

/**
 * Never throws. One file per key, the first WAIT written exclusively (`wx`), so two gates never lose each other's wait.
 * @param {{ dir: string | (() => string), key: string, verdict: string, nowMs: number }} o
 * @returns {number | null}
 */
export function keepWait({ dir: given, key, verdict, nowMs }) {
  try {
    const dir = typeof given === 'function' ? given() : given;
    const file = path.join(dir, fileOf(key));
    /** @type {Record<string, string>} */
    const waits = {};
    try {
      const at = fs.readFileSync(file, 'utf8').trim();
      if (at) waits[key] = at;
    } catch {
      // no wait yet
    }
    const r = waitedSeconds(waits, { key, verdict, nowMs });
    if (!r.waits[key]) fs.rmSync(file, { force: true });
    else if (r.waits[key] !== waits[key]) {
      // A new wait, or one older than a day started again.
      if (waits[key]) fs.rmSync(file, { force: true });
      fs.mkdirSync(dir, { recursive: true });
      try {
        fs.writeFileSync(file, r.waits[key], { flag: 'wx' });
      } catch (error) {
        if (/** @type {any} */ (error)?.code !== 'EEXIST') throw error;
      }
    }
    return r.waited_s;
  } catch {
    return null;
  }
}

/** #1739: null for unread, as settings.mjs --marks-file wrote it. @param {unknown} file @returns {{ bug_fix: boolean, locked_test: string | null } | null} */
export function marksOf(file) {
  try {
    const m = typeof file === 'string' && file ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
    return typeof m?.bug_fix === 'boolean' ? { bug_fix: m.bug_fix, locked_test: text(m.locked_test) } : null;
  } catch {
    return null;
  }
}

/** @param {Record<string, any>} a @param {{ nowMs?: number, waited?: number | null, lease?: Record<string, any> | null, marks?: { bug_fix: boolean, locked_test: string | null } | null }} [o] */
export function gateRunRow(a, { nowMs = Date.now(), waited = null, lease = null, marks } = {}) {
  const verdict = String(a.verdict ?? '');
  if (!['GO', 'WAIT', 'STOP'].includes(verdict)) throw new Error(`a gate's verdict is GO, WAIT or STOP, not "${verdict}"`);
  const recordedAt = new Date(nowMs).toISOString();
  const [left, ...leftRest] = String(a.left ?? '').split(' ');
  const [weekLeft, ...weekRest] = String(a.week ?? '').split(' ');
  const usage = usageFrom({ note: a['usage-note'], stoodIn: a['stood-in'] === '1', pct: left });
  const [l1, l5] = String(a.load ?? '').split(/\s+/);
  const held = lease?.outcome === 'held' ? lease.lease : null;
  const mine = lease && ['taken', 'renewed', 'taken_over'].includes(lease.outcome) ? lease.lease : null;
  const started = num(a.started);
  return {
    run_id: `${recordedAt}:${os.hostname()}:${process.pid}`,
    recorded_at: recordedAt,
    started_at: started == null ? null : new Date(started * 1000).toISOString(),
    source: text(a.source, 40) ?? 'gate',
    train_issue: int(a.train),
    car_issue: int(a.car),
    lane: text(a.lane, 20),
    account: text(a.account, 40),
    verdict,
    // A skew's reason carries its sentence and the recovery's commands (#780).
    reason: text(a.reason, 600),
    stop_check: verdict === 'STOP' && STOP_CHECKS.includes(a['stop-check']) ? a['stop-check'] : null,
    exit_code: int(a.exit),
    load_1m: num(l1),
    load_5m: num(l5),
    cores: int(a.cores),
    lanes_running: int(a['lanes-running']),
    reserve_pct: num(a.reserve),
    weekly_reserve_pct: num(a['weekly-reserve']),
    weekly_ignored: a['weekly-ignored'] === '1',
    five_hour_left_pct: num(left),
    five_hour_resets_at: num(left) == null ? null : when(leftRest.join(' ')),
    weekly_left_pct: num(weekLeft),
    weekly_resets_at: num(weekLeft) == null ? null : when(weekRest.join(' ')),
    usage_from: usage.from,
    usage_age_s: usage.age_s,
    waited_s: waited,
    lease_outcome: lease ? text(lease.outcome, 20) : null,
    lease_id: text(mine?.lease_id, 100),
    lease_generation: text(lease?.generation, 40),
    lease_expires_at: when((mine ?? held)?.expires_at),
    lease_holder_train: held ? int(held.train) : null,
    lease_holder_car: held ? int(held.car) : null,
    ...goColumns(verdict, a.car, marks),
  };
}

/** A car's GO alone carries its marks. @param {string} verdict @param {unknown} car @param {{ bug_fix: boolean, locked_test: string | null } | null | undefined} marks */
function goColumns(verdict, car, marks) {
  const go = verdict === 'GO' && car != null ? marks : null;
  return { bug_fix: go?.bug_fix ?? null, locked_test: go?.locked_test ?? null };
}

/** The columns a gate_runs table may lack until `setup.sh --tables` adds them. */
const LATE = Object.freeze(['account', 'bug_fix', 'locked_test']);

/**
 * Never throws; says a failure once on stderr.
 * @param {Record<string, any>} row
 * @param {{ env?: NodeJS.ProcessEnv, write?: typeof record, warn?: (line: string) => void }} [o]
 */
export async function writeGateRun(row, { env = process.env, write = record, warn = (line) => process.stderr.write(`${line}\n`) } = {}) {
  const say = (/** @type {string} */ why) => warn(`== gate_runs: not written (${why}); the verdict stands`);
  try {
    if (env.GATE_RUNS_FILE) {
      fs.appendFileSync(env.GATE_RUNS_FILE, `${JSON.stringify(row)}\n`);
      return { ok: true };
    }
    let left = row;
    let r = await write({ gate_runs: [left] }, { env, warn: () => true });
    /** @type {string[]} */
    const dropped = [];
    // A table not set up for them refuses a late column: the row goes again without each one a refusal names.
    while (!r.ok && /no such field/i.test(String(r.error ?? ''))) {
      const late = lateRefused(r.error, LATE, [left]);
      if (!late.length) break;
      dropped.push(...late);
      left = Object.fromEntries(Object.entries(left).filter(([c]) => !late.includes(c)));
      r = await write({ gate_runs: [left] }, { env, warn: () => true });
    }
    if (r.ok && dropped.length) warn(`== gate_runs: written without ${dropped.join(', ')} (bash rational-trains/quality/setup.sh --tables adds ${dropped.length === 1 ? 'it' : 'them'})`);
    if (!r.ok) say(String(r.error ?? 'no reason given').slice(0, 200));
    return r;
  } catch (error) {
    say(String(/** @type {any} */ (error)?.message ?? error).split('\n')[0].slice(0, 200));
    return { ok: false };
  }
}

/** One pattern, read here and by BigQuery (RE2) alike; "usage unreadable" (a 429) is not one. */
export const WINDOW_WAIT = '^<[0-9]+% of the (5-hour|weekly) window left';
const WINDOW_RE = new RegExp(WINDOW_WAIT);

/** @param {unknown} verdict @param {unknown} reason @returns {'5-hour' | 'weekly' | null} */
export function windowOf(verdict, reason) {
  if (verdict !== 'WAIT') return null;
  const m = String(reason ?? '').match(WINDOW_RE);
  return m ? /** @type {'5-hour' | 'weekly'} */ (m[1]) : null;
}

/** @param {unknown} v */
const utc = (v) => utcMinute(bqMs(v));
/** Unrounded: 9.5 is under a 10% reserve, and a rounded "10%" would hide that. @param {unknown} v */
const pctOf = (v) => {
  const n = num(v);
  return n == null ? '?' : String(n);
};

const PREVIOUS_COLUMNS = ['verdict', 'reason', 'recorded_at', 'reserve_pct', 'weekly_reserve_pct', 'five_hour_resets_at', 'weekly_resets_at'];

/** @param {number} train @param {string} since @param {string} pattern */
const previousText = (train, since, pattern) =>
  `SELECT ${PREVIOUS_COLUMNS.join(', ')} FROM \`{{project}}.{{dataset}}.gate_runs\` WHERE recorded_at >= ${since} AND train_issue = ${Math.trunc(Number(train))} AND car_issue IS NOT NULL AND (verdict = 'GO' OR (verdict = 'WAIT' AND REGEXP_CONTAINS(IFNULL(reason, ''), ${pattern}))) AND ${ofRepo(null, { raw: true })} ORDER BY recorded_at DESC LIMIT 1`;

/** Run before this run's own row is written; this deployment's rows alone. @param {number} train */
export const previousSql = (train) => ({
  bigquery: previousText(train, 'TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 30 DAY)', `r'${WINDOW_WAIT}'`),
  sqlite: previousText(train, "unixepoch('now', '-30 days', 'subsec')", `'${WINDOW_WAIT}'`),
});

/** @param {Record<string, any>[]} rows @param {number} train */
export function previousOf(rows, train) {
  const mine = rows.filter((r) => r && r.train_issue === train && r.car_issue != null && (r.verdict === 'GO' || windowOf(r.verdict, r.reason)));
  return mine.sort((a, b) => (bqMs(a.recorded_at) ?? 0) - (bqMs(b.recorded_at) ?? 0)).at(-1) ?? null;
}

/**
 * Pure.
 * @param {Record<string, any> | null} previous
 * @param {Record<string, any>} row
 * @param {{ position?: { n: number, total: number } | null }} [o]
 * @returns {{ kind: 'pause' | 'resume', message: string } | null}
 */
export function pushFor(previous, row, { position = null } = {}) {
  if (row.train_issue == null || row.car_issue == null) return null;
  const now = windowOf(row.verdict, row.reason);
  const before = previous ? windowOf(previous.verdict, previous.reason) : null;
  const t = row.train_issue;
  if (now) {
    if (before) return null;
    const weekly = now === 'weekly';
    const figure = pctOf(weekly ? row.weekly_left_pct : row.five_hour_left_pct);
    const reserve = pctOf(weekly ? row.weekly_reserve_pct : row.reserve_pct);
    const lanes = !weekly && row.lanes_running > 0 ? ` (${row.lanes_running} lane${row.lanes_running > 1 ? 's' : ''} running)` : '';
    const resets = utc(weekly ? row.weekly_resets_at : row.five_hour_resets_at);
    return { kind: 'pause', message: `⏸️ #${t} paused: ${now} ${figure}% < ${reserve}% reserve${lanes}, resets ${resets ?? 'at a time the endpoint did not give'}; car #${row.car_issue} waits, and the gate is run again every 10 minutes` };
  }
  if (row.verdict !== 'GO' || !before) return null;
  const why = resumeWhy(before, previous ?? {}, row);
  const car = position ? `car ${position.n}/${position.total} #${row.car_issue}` : `car #${row.car_issue}`;
  return { kind: 'resume', message: `▶️ #${t} resumed: ${car} started${why ? ` (${why})` : ''}` };
}

/** @param {'5-hour' | 'weekly'} window @param {Record<string, any>} previous @param {Record<string, any>} row */
function resumeWhy(window, previous, row) {
  const weekly = window === 'weekly';
  if (weekly && row.weekly_ignored) return "Weekly window: ignored, the owner's business decision for this train";
  const was = bqMs(weekly ? previous.weekly_resets_at : previous.five_hour_resets_at);
  const is = bqMs(weekly ? row.weekly_resets_at : row.five_hour_resets_at);
  // A reset moves the time by a window's length; the endpoint's own time may move by seconds between reads.
  if (was != null && is != null && Math.abs(is - was) > 10 * 60_000) return `the ${window} window reset`;
  const reserveWas = num(weekly ? previous.weekly_reserve_pct : previous.reserve_pct);
  const reserve = num(weekly ? row.weekly_reserve_pct : row.reserve_pct);
  if (reserveWas != null && reserve != null && reserve < reserveWas) return reserve === 0 && weekly ? 'the weekly check is off' : `the ${window} reserve is now ${reserve}%`;
  return null;
}

/** @template T @param {Promise<T>} p @param {number} ms @param {string} what @returns {Promise<T>} */
function within(p, ms, what) {
  /** @type {NodeJS.Timeout | undefined} */
  let timer;
  /** @type {Promise<never>} */
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}: no answer in ${ms / 1000} s`)), ms);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

/** @typedef {import('../quality/journal.mjs').Sql} Sql */

/** Cut at its bound: an open request would keep this process alive past gate.sh's timeout. @param {Sql} sql */
const readJournal = (sql) => journalQuery(sql, { token: gcloudToken(), from: 'write', fetchImpl: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(BUDGET_MS.memory) }) });

/**
 * Never throws.
 * @param {number} train
 * @param {{ env?: NodeJS.ProcessEnv, read?: (sql: Sql) => Promise<Record<string, any>[]> }} [o]
 * @returns {Promise<{ ok: true, row: Record<string, any> | null } | { ok: false, error: string }>}
 */
export async function readPrevious(train, { env = process.env, read = readJournal } = {}) {
  try {
    if (env.GATE_RUNS_FILE) {
      /** @type {string[]} */
      let lines = [];
      try {
        lines = fs.readFileSync(env.GATE_RUNS_FILE, 'utf8').split('\n').filter(Boolean);
      } catch {
        // no row yet
      }
      return { ok: true, row: previousOf(lines.map((l) => JSON.parse(l)), train) };
    }
    if (qualityOff(env)) return { ok: false, error: 'the journal is off (RT_QUALITY_OFF=1), so the last pause is not known' };
    const rows = await within(read(previousSql(train)), BUDGET_MS.memory, 'gate_runs');
    return { ok: true, row: rows[0] ?? null };
  } catch (error) {
    return { ok: false, error: String(/** @type {any} */ (error)?.message ?? error).split('\n')[0].slice(0, 200) };
  }
}

/** #1739: the marks journalled with the car's first GO in its train, the car's start; the lock and its arm read these. @param {number} car @param {number | null} train */
const goMarksSql = (car, train) =>
  `SELECT bug_fix, locked_test FROM \`{{project}}.{{dataset}}.gate_runs\` WHERE car_issue = ${Math.trunc(Number(car))}${train ? ` AND train_issue = ${Math.trunc(Number(train))}` : ''} AND verdict = 'GO' AND ${ofRepo(null, { raw: true })} ORDER BY recorded_at LIMIT 1`;

/**
 * Null with no GO row; throws when the journal cannot be read. A GO row from before the marks marks nothing.
 * @param {number} car @param {number | null} train @param {{ read?: (sql: string) => Promise<Record<string, any>[]> }} [o]
 * @returns {Promise<{ bugFix: boolean, lockedTest: string | null } | null>}
 */
export async function goMarks(car, train, { read = (sql) => journalQuery(sql, { token: gcloudToken(), from: 'write' }) } = {}) {
  const [row] = await read(goMarksSql(car, train));
  return row ? { bugFix: String(row.bug_fix) === 'true', lockedTest: text(row.locked_test) } : null;
}

/** This file reads no issue body: settings.mjs --place-file wrote it. @param {string | null} file @returns {{ n: number, total: number } | null} */
function placeOf(file) {
  try {
    if (!file) return null;
    const p = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Number.isInteger(p?.n) && Number.isInteger(p?.total) && p.n >= 1 && p.n <= p.total ? { n: p.n, total: p.total } : null;
  } catch {
    return null;
  }
}

/**
 * BUDGET_MS.push at most: the gate waits for it. Never throws. Sent null is no channel, notify.sh's exit 2 too (#1330).
 * @param {string} message
 * @param {{ env?: NodeJS.ProcessEnv, spawn?: typeof spawnSync, repo?: Record<string, string> }} [o]
 * @returns {{ sent: boolean | null, why?: string }}
 */
export function sendPush(message, { env = process.env, spawn = spawnSync, repo = repoEnv() } = {}) {
  const cmd = env.WATCHDOG_NOTIFY_CMD;
  if (!cmd) return { sent: false, why: 'no WATCHDOG_NOTIFY_CMD' };
  try {
    const r = spawn('sh', ['-c', cmd], { input: message, env: pushEnv({ ...repo, ...env }), stdio: ['pipe', 'ignore', 'ignore'], timeout: BUDGET_MS.push });
    if (r.status === NO_TOPIC) return { sent: null };
    return r.status === 0 ? { sent: true } : { sent: false, why: r.error ? String(r.error.message).slice(0, 120) : `exit ${r.status ?? r.signal}` };
  } catch (error) {
    return { sent: false, why: String(/** @type {any} */ (error)?.message ?? error).slice(0, 120) };
  }
}

/** The journal is read only when a notice could follow: a channel to push it, or a journal to keep it (#1272). @param {Record<string, any>} row @param {NodeJS.ProcessEnv} env */
export const mayPush = (row, env) => (Boolean(env.WATCHDOG_NOTIFY_CMD) || !qualityOff(env)) && row.train_issue != null && row.car_issue != null && (row.verdict === 'GO' || windowOf(row.verdict, row.reason) != null);

/** @typedef {import('./notify.mjs').Journal} Journal */
/** @type {Journal} */
const noticeJournal = (rows) => journalWrite(rows, { timeoutMs: BUDGET_MS.notice });

/**
 * The notice in the journal first, then the push where a channel is set (#1272); said on stderr unless there is none.
 * @param {string} kind @param {string} message @param {Record<string, any>} row
 * @param {{ env: NodeJS.ProcessEnv, send: typeof sendPush, journal: Journal, warn: (line: string) => void }} o
 */
function noticeOf(kind, message, row, { env, send, journal, warn }) {
  let why = 'not delivered';
  const push = (/** @type {string} */ severity) => {
    const r = send(message, { env: { ...env, RT_NOTICE_SEVERITY: severity } });
    why = r.why ?? why;
    return { pushed: r.sent, error: r.why ?? null };
  };
  const pushed = notify({ kind, train: row.train_issue, car: row.car_issue, text: message }, { push: env.WATCHDOG_NOTIFY_CMD ? push : null, journal, level: levelOf(env) });
  if (pushed !== null) warn(pushed ? `== gate push: sent: ${message}` : `== gate push: not delivered (${why}): ${message}; the verdict stands`);
  return pushed === true;
}

/** @param {(line: string) => void} warn @param {unknown} error @returns {null} */
function notSent(warn, error) {
  warn(`== gate push: not sent (${String(/** @type {any} */ (error)?.message ?? error).split('\n')[0].slice(0, 200)}); the verdict stands`);
  return null;
}

/**
 * Never throws; not kept when this run's row did not land, or the next run would keep it again every 10 minutes. #1459: the
 * pause and the resume are journal rows alone; a window wait reaches the phone from the snapshot's notifier, past its limit.
 * @param {{ ok: true, row: Record<string, any> | null, error?: undefined } | { ok: false, error: string, row?: undefined }} previous
 * @param {Record<string, any>} row
 * @param {{ env?: NodeJS.ProcessEnv, remembered?: boolean, placeFile?: string | null, warn?: (line: string) => void, journal?: Journal }} [o]
 */
export async function pushStep(previous, row, { env = process.env, remembered = true, placeFile = null, warn = (line) => process.stderr.write(`${line}\n`), journal = noticeJournal } = {}) {
  try {
    if (!previous.ok) {
      warn(`== gate push: not sent (the train's last pause could not be read: ${previous.error}); the verdict stands`);
      return null;
    }
    const push = pushFor(previous.row, row, { position: placeOf(placeFile) });
    if (!push) return null;
    if (!remembered) {
      warn(`== gate push: not sent (this run's row was not written, so the ${push.kind} could not be remembered): ${push.message}; the verdict stands`);
      return null;
    }
    notify({ kind: push.kind, train: row.train_issue, car: row.car_issue, text: push.message }, { push: null, journal, level: levelOf(env) });
    return { ...push, sent: null };
  } catch (error) {
    return notSent(warn, error);
  }
}

const UNREADABLE_RE = /^usage unreadable(?:: (.*?))?(?:, account ([a-z][a-z0-9_-]{0,19}))?$/;

/** @param {unknown} verdict @param {unknown} reason @returns {{ last: string | null, account: string | null } | null} */
export function unreadableOf(verdict, reason) {
  if (verdict !== 'WAIT') return null;
  const m = String(reason ?? '').match(UNREADABLE_RE);
  return m ? { last: m[1] || null, account: m[2] ?? null } : null;
}

/** @typedef {{ since: string, last?: string, pushed?: boolean }} UnreadableRun */

const UNREADABLE_GAP_MS = 20 * 60_000;

/**
 * Once a run, for a car's run only. Pure.
 * @param {Record<string, UnreadableRun>} runs
 * @param {Record<string, any>} row
 * @param {{ nowMs: number, minutes: number }} o
 * @returns {{ runs: Record<string, UnreadableRun>, push: string | null }}
 */
export function unreadableStep(runs, row, { nowMs, minutes }) {
  if (row.verdict === 'GO') return { runs: {}, push: null };
  /** @type {Record<string, UnreadableRun>} An account may be named `constructor`: no prototype to read it from. */
  const next = Object.create(null);
  for (const [k, r] of Object.entries(runs ?? {})) if (nowMs - Date.parse(r?.last ?? r?.since) < UNREADABLE_GAP_MS) next[k] = { ...r };
  const key = row.account ?? '';
  const u = unreadableOf(row.verdict, row.reason);
  if (!u) {
    delete next[key];
    return { runs: next, push: null };
  }
  const run = (next[key] ??= { since: new Date(nowMs).toISOString() });
  run.last = new Date(nowMs).toISOString();
  const min = Math.floor((nowMs - Date.parse(run.since)) / 60_000);
  if (run.pushed || min < minutes || row.train_issue == null || row.car_issue == null) return { runs: next, push: null };
  run.pushed = true;
  const of = u.account ? ` of account ${u.account}` : '';
  return { runs: next, push: `⚠️ #${row.train_issue} waiting: the usage window${of} has been unreadable for ${min} min (last: ${u.last ?? 'no reason given'}); the gate keeps asking every 5 minutes.` };
}

/** @param {NodeJS.ProcessEnv} env @param {(line: string) => void} warn */
function pushMinutes(env, warn) {
  try {
    const n = Number(loadSettings({ env }).get('unreadablePushMinutes'));
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch (error) {
    warn(`== gate push: none for an unreadable window (${String(/** @type {any} */ (error)?.message ?? error).split('\n')[0].slice(0, 200)})`);
    return null;
  }
}

/**
 * The run is marked pushed before the send: a failing channel is said once, not retried at every gate. Never throws.
 * @param {{ dir: () => string, key: string, row: Record<string, any>, nowMs: number, env?: NodeJS.ProcessEnv, warn?: (line: string) => void, send?: typeof sendPush, journal?: Journal }} o
 * @returns {{ message: string, sent: boolean } | null}
 */
export function unreadablePush({ dir: dirOf, key, row, nowMs, env = process.env, warn = (line) => process.stderr.write(`${line}\n`), send = sendPush, journal = noticeJournal }) {
  try {
    const dir = dirOf();
    const file = path.join(dir, `${fileOf(key)}.unreadable`);
    /** @type {Record<string, UnreadableRun>} */
    let runs = {};
    try {
      runs = JSON.parse(fs.readFileSync(file, 'utf8')) ?? {};
    } catch {
      // no run yet
    }
    const could = (Boolean(env.WATCHDOG_NOTIFY_CMD) || !qualityOff(env)) && row.car_issue != null && unreadableOf(row.verdict, row.reason) != null;
    const minutes = (could && pushMinutes(env, warn)) || Infinity;
    const r = unreadableStep(runs, row, { nowMs, minutes });
    if (Object.keys(r.runs).length === 0) fs.rmSync(file, { force: true });
    else {
      fs.mkdirSync(dir, { recursive: true });
      const tmp = `${file}.${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify(r.runs));
      fs.renameSync(tmp, file);
    }
    if (!r.push) return null;
    return { message: r.push, sent: noticeOf('unreadable', r.push, row, { env, send, journal, warn }) };
  } catch (error) {
    return notSent(warn, error);
  }
}

const OPTIONS = /** @type {const} */ ({
  verdict: { type: 'string' },
  reason: { type: 'string' },
  'stop-check': { type: 'string' },
  exit: { type: 'string' },
  source: { type: 'string' },
  train: { type: 'string' },
  car: { type: 'string' },
  lane: { type: 'string' },
  'lanes-running': { type: 'string' },
  load: { type: 'string' },
  cores: { type: 'string' },
  reserve: { type: 'string' },
  'weekly-reserve': { type: 'string' },
  'weekly-ignored': { type: 'string' },
  left: { type: 'string' },
  week: { type: 'string' },
  'usage-note': { type: 'string' },
  account: { type: 'string' },
  'stood-in': { type: 'string' },
  test: { type: 'string' },
  'lease-state': { type: 'string' },
  started: { type: 'string' },
  'place-file': { type: 'string' },
  'marks-file': { type: 'string' },
});

/** @param {string[]} argv @param {{ env?: NodeJS.ProcessEnv, nowMs?: number }} [o] */
export async function main(argv, { env = process.env, nowMs = Date.now() } = {}) {
  try {
    const { values: a } = parseArgs({ args: argv, options: OPTIONS, strict: false });
    let lease = null;
    if (typeof a['lease-state'] === 'string' && a['lease-state']) {
      try {
        lease = JSON.parse(fs.readFileSync(a['lease-state'], 'utf8'));
      } catch {
        lease = null;
      }
    }
    const test = a.test === '1';
    const key = a.car ? `${a.train ?? '?'}:${a.car}` : `check:${a.source ?? 'gate'}`;
    const waited = test && !env.GATE_WAITS_DIR ? null : keepWait({ dir: () => waitsDir(env), key, verdict: String(a.verdict), nowMs });
    const row = gateRunRow(a, { nowMs, waited, lease, marks: marksOf(a['marks-file']) });
    const keepRuns = a.car && (!test || env.GATE_WAITS_DIR) ? () => unreadablePush({ dir: () => waitsDir(env), key, row, nowMs, env }) : () => null;
    if (test && !env.GATE_RUNS_FILE && env.GATE_RUNS_SEND !== '1') {
      keepRuns();
      return 0;
    }
    // The push's memory, read before this run's row is written, and only when a push could follow.
    const previous = mayPush(row, env) ? await readPrevious(/** @type {number} */ (row.train_issue), { env }) : null;
    const written = await writeGateRun(row, { env });
    if (previous) await pushStep(previous, row, { env, remembered: written.ok === true, placeFile: typeof a['place-file'] === 'string' ? a['place-file'] : null });
    keepRuns();
  } catch (error) {
    process.stderr.write(`== gate_runs: not written (${String(/** @type {any} */ (error)?.message ?? error).split('\n')[0].slice(0, 200)}); the verdict stands\n`);
  }
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
