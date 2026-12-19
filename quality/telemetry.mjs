#!/usr/bin/env node
// @ts-check
// node rational-trains/quality/telemetry.mjs --print [--days 14] | --sample | --export [--days 14] | --register | --revoke [--root <product>] | --reset | --send | --health
// One anonymous envelope per car merged in the window, numbers only (telemetry/fields.json): printed, or queued in the outbox.
// Only --send posts the outbox, and only under RT_TELEMETRY=on, to RT_TELEMETRY_URL with this machine's token, in the newest
// version the receiver's health lists. --health prints that answer as one JSON line.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { config } from '../lib/config.mjs';
import { deploymentOf, STATE_HOME } from '../lib/files.mjs';
import { FIRST, folderTransport, httpsTransport, PROCESSED, REJECTED } from '../lib/inbox.mjs';
import { platformOf } from '../lib/platform.mjs';
import { isProductLive } from '../lib/product.mjs';
import { compareReleases, isRelease as isSystemRelease } from '../lib/release.mjs';
import { isMainModule, loadSettings, machinePath, readIfThere } from '../lib/settings.mjs';
import { running } from '../lib/supervise.mjs';
import { bqMs } from '../lib/time.mjs';
import { rtVersion } from '../lib/version.mjs';
import { gcloudToken, ofRepo, query } from './journal.mjs';
import { sizeClass } from './pr-size.mjs';

/** @typedef {Record<string, any>} Row */
/** @typedef {{ repo: string, key: number, issue: string | null, prs: Row[], diffs: Row[], reviews: Row[], findings: Row[], tests: Row[], events: Row[], costs: Row[], gates: Row[] }} Car */

const here = path.dirname(fileURLToPath(import.meta.url));
const readData = (/** @type {string} */ name) => JSON.parse(fs.readFileSync(path.join(here, 'telemetry', name), 'utf8'));
export const FIELDS = readData('fields.json');
const OTHER = 'other';
const DAY_MS = 86_400_000;
/** What the deployed receiver takes (fields.json): a four-part release goes as null, never refused there. */
const SENT = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
const sentVersion = (/** @type {unknown} */ v) => (SENT.test(String(v)) ? v : null);
const SAMPLE_SALT = 'sample';
/** #956's release, the first copy whose queue writes queue_stopped and whose gate passes stop_check. */
export const ERRORS_SINCE = '0.7.26';
const recordsErrors = (/** @type {unknown} */ v) => isSystemRelease(v) && compareReleases(v, ERRORS_SINCE) >= 0;

const view = (/** @type {string} */ name, /** @type {string} */ columns, where = '') => `SELECT ${columns} FROM \`{{project}}.{{dataset}}.${name}\` WHERE ${ofRepo()}${where}`;
const SINCE = ' AND pr >= CAST(@from AS INT64)';
const REVIEW_NUMBERS = ['kept', 'verified_real', 'verified_false', 'real_critical', 'dropped', 'same_place', 'changed_read', 'changed_files', 'seconds', 'tokens_input', 'tokens_cached', 'tokens_output'];
const CARS_SQL = view('cars_latest', 'pr, car_issue, branch, opened_at, merged_at, developer_model, developer_effort, repo', ' AND merged_at IS NOT NULL');
const GATES_SQL = view('gate_runs_latest', 'car_issue, verdict, waited_s, stop_check', " AND source = 'gate' AND car_issue IS NOT NULL");
const BY_PR = Object.freeze({
  diffs: view('car_diffs_latest', 'pr, path, additions, deletions, comment_additions, comment_deletions, blank_additions, blank_deletions', SINCE),
  reviews: view('review_runs_latest', `pr, head, train_run_at, recorded_at, round, reviewer, model, effort, gate, billing, harness, late, cost_usd, ${REVIEW_NUMBERS.join(', ')}`, `${SINCE} ORDER BY pr, recorded_at, reviewer`),
  findings: view('findings_latest', 'pr, head, reviewer, train_run_at, recorded_at, kind, severity, verdict', SINCE),
  tests: view('test_runs_cars', 'car_pr AS pr, verdict, tests_total, tests_failed, run_seconds, cost_usd, scope, files_selected, coverage_build, dirty', ' AND car_pr >= CAST(@from AS INT64) ORDER BY started_at, run_id'),
  events: view('car_events_latest', 'pr, event_id, stage, ts, detail, rt_version', `${SINCE} AND stage IN ('tests_start', 'tests_end', 'review_start', 'review_landed', 'merged', 'live', 'production_verified', 'queue_stopped')`),
  costs: view('car_costs_latest', 'pr, review_cost_usd, test_cost_usd, session_cost_usd', SINCE),
});
const isRelease = (/** @type {Row} */ pr) => String(pr.branch ?? '').startsWith('train/');

/**
 * The cars whose last merge is in the window, each with its merged PRs' rows; a car is v_railgun's, its issue or a PR with no issue.
 * @param {number} days @param {number} now
 * @returns {Promise<Car[]>}
 */
async function readCars(days, now) {
  const token = gcloudToken();
  /** @type {Map<string, Car>} */
  const cars = new Map();
  for (const row of await query(CARS_SQL, { token })) {
    if (isRelease(row)) continue;
    const key = row.car_issue == null ? -Number(row.pr) : Number(row.car_issue);
    const id = `${row.repo}\n${key}`;
    if (!cars.has(id)) cars.set(id, { repo: row.repo, key, issue: row.car_issue ?? null, prs: [], diffs: [], reviews: [], findings: [], tests: [], events: [], costs: [], gates: [] });
    cars.get(id)?.prs.push(row);
  }
  const since = now - days * DAY_MS;
  const lastMerge = (/** @type {Car} */ c) => Math.max(...c.prs.map((p) => bqMs(p.merged_at) ?? -Infinity));
  const recent = [...cars.values()].filter((c) => lastMerge(c) >= since).sort((a, b) => lastMerge(a) - lastMerge(b));
  if (!recent.length) return [];
  const params = { from: String(Math.min(...recent.flatMap((c) => c.prs.map((p) => Number(p.pr))))) };
  const [gates, ...answers] = await Promise.all([query(GATES_SQL, { token }), ...Object.values(BY_PR).map((sql) => query(sql, { token, params }))]);
  const tables = Object.keys(BY_PR);
  for (const car of recent) {
    const mine = new Set(car.prs.map((p) => String(p.pr)));
    answers.forEach((rows, i) => (/** @type {any} */ (car)[tables[i]] = rows.filter((r) => mine.has(String(r.pr)))));
    car.gates = car.issue == null ? [] : gates.filter((g) => String(g.car_issue) === String(car.issue));
  }
  return recent;
}

const n = (/** @type {unknown} */ v) => (v == null || v === '' ? null : Number(v));
const bool = (/** @type {unknown} */ v) => (v == null ? null : v === true || v === 'true');
const usd = (/** @type {number | null} */ v) => (v == null ? null : Math.round(v * 1e4) / 1e4);
/** @param {(number | null)[]} values */
const total = (values) => {
  const known = /** @type {number[]} */ (values.filter((v) => v != null && Number.isFinite(v)));
  return known.length ? known.reduce((a, b) => a + b, 0) : null;
};
/** Null when any part is unknown: a partial sum would read as the whole. @param {(number | null)[]} values */
const whole = (values) => (values.every((v) => v != null && Number.isFinite(v)) ? total(values) : null);
/** @param {unknown} value @param {string} list */
const closed = (value, list) => (value == null ? null : FIELDS.lists[list].includes(String(value)) ? String(value) : OTHER);
/** @param {unknown[]} values @param {string} list */
const counts = (values, list) => {
  const out = Object.fromEntries([...FIELDS.lists[list], OTHER].map((k) => [k, 0]));
  for (const v of values) out[/** @type {string} */ (closed(v ?? 'none', list))] += 1;
  return out;
};
/** The gate's verdict word only: its words in brackets can name files. @param {unknown} gate */
const gateWord = (gate) => (gate == null ? null : String(gate).split(/[\s(]/)[0]);
/** One value across the car's PRs, or none, as v_railgun reads a car's model. @param {unknown[]} values */
const one = (values) => {
  const seen = new Set(values.filter((v) => v != null));
  return seen.size === 1 ? [...seen][0] : null;
};

/** The salt makes the car's key; it never leaves this machine: rt#203 @param {string} salt @param {string} repo @param {number} key */
export const carKey = (salt, repo, key) => crypto.createHmac('sha256', salt).update(`${repo}\n${key}`).digest('hex');

/** @param {string} home @param {string | null} deployment @param {'salt' | 'token'} kind */
export const machineFile = (home, deployment, kind) => machinePath(home, `telemetry-${deployment ?? FIRST}.${kind}`);
/** @param {{ home?: string, deployment?: string | null }} [o] */
export const tokenFile = ({ home = os.homedir(), deployment = deploymentOf() } = {}) => machineFile(home, deployment, 'token');

/** Made once per installation, mode 600, linked in whole so a reader never sees half of it. @param {{ home?: string, deployment?: string | null }} [o] */
export function saltOf({ home = os.homedir(), deployment = deploymentOf() } = {}) {
  const file = machineFile(home, deployment, 'salt');
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const part = `${file}.${process.pid}.part`;
    fs.writeFileSync(part, `${crypto.randomBytes(32).toString('hex')}\n`, { mode: 0o600 });
    try {
      fs.linkSync(part, file);
    } catch (error) {
      if (/** @type {any} */ (error)?.code !== 'EEXIST') throw error;
    } finally {
      fs.rmSync(part, { force: true });
    }
  }
  const salt = fs.readFileSync(file, 'utf8').trim();
  if (!/^[0-9a-f]{64}$/.test(salt)) throw new Error(`${file} is not a salt this tool made: remove it, and the next run makes a new one (every car then has a new key)`);
  return salt;
}

/**
 * Each car's answer as the outbox holds it (#208, #1111): a 202 or 409 receipt wins over a rejected file; null without a
 * salt, which is read here, never made.
 * @param {Row[]} cars rows with repo and car_issue @param {{ salt: string | null, receipts: string | null, rejected: string[] }} o
 * @returns {{ car: number, key: string, ack: 'taken' | 'rejected' | 'waiting' }[] | null}
 */
export function acksOf(cars, { salt, receipts, rejected }) {
  if (!salt) return null;
  const taken = new Set(
    String(receipts ?? '')
      .split('\n')
      .map((l) => parsed(l))
      .filter((r) => r?.answer === 202 || r?.answer === 409)
      .map((r) => r.car_key),
  );
  return cars.map((c) => {
    const key = carKey(salt, String(c.repo), Number(c.car_issue));
    return { car: Number(c.car_issue), key, ack: taken.has(key) ? 'taken' : rejected.includes(`telemetry-car.${key}.json`) ? 'rejected' : 'waiting' };
  });
}

/** @param {string} dir @returns {string[] | null} */
const namesIn = (dir) => {
  try {
    return fs.readdirSync(dir);
  } catch {
    return null;
  }
};

/** @param {string | null} text */
function receiptsOf(text) {
  if (text == null) return null;
  const taken = text.split('\n').map((l) => parsed(l)).filter((r) => r?.answer === 202 || r?.answer === 409);
  return { taken: taken.length, newest_day: taken.map((r) => String(r.day ?? '')).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().at(-1) ?? null };
}

/**
 * The status source's telemetry (#1111), read and never made: consent, the outbox's envelopes, the recorded export and
 * send, the receiver's receipts at their day's precision, each merged car's answer. The salt is read for the cars' keys
 * and the token not at all: neither leaves this function.
 * @param {{ cars?: Row[], home?: string, settings?: { get: (key: string) => any }, now?: Date }} [o]
 */
export function telemetryStatus({ cars = [], home = os.homedir(), settings = loadSettings(), now = new Date() } = {}) {
  const deployment = settings.get('deployment') ?? null;
  const dir = outboxDir({ home, deployment });
  const salt = readIfThere(machineFile(home, deployment, 'salt'))?.trim() || null;
  const receipts = readIfThere(path.join(dir, RECEIPTS));
  const rejected = namesIn(path.join(dir, REJECTED)) ?? [];
  const merged = cars.filter((c) => c.state === 'MERGED' && Number(c.car_issue) > 0);
  const acks = acksOf(merged, { salt, receipts, rejected }) ?? [];
  return {
    consent: settings.get('telemetry') === 'on' ? 'on' : 'off',
    outbox: dir,
    read_at: now.toISOString(),
    ...envelopesIn(dir, rejected),
    ...outcomesIn(dir),
    receipts: receiptsOf(receipts),
    scheduled_at: readIfThere(path.join(dir, STAMP))?.trim() || null,
    salted: salt != null,
    cars: acks.map((a, i) => ({ train: Number(merged[i].train_issue) || null, car: a.car, ack: a.ack })),
  };
}

/** Null counts when the outbox is not there. @param {string} dir @param {string[]} rejected */
function envelopesIn(dir, rejected) {
  const names = namesIn(dir);
  const count = (/** @type {string[]} */ list) => (names == null ? null : list.filter((n) => CAR_FILE.test(n)).length);
  return { pending: count(names ?? []), rejected: count(rejected) };
}

/** @param {string} dir */
function outcomesIn(dir) {
  const outcomes = parsed(readIfThere(path.join(dir, OUTCOMES)) ?? '');
  if (!outcomes) return { export: null, send: null, unrecorded: `no ${OUTCOMES} in ${dir}: no export or send has recorded its outcome here yet (the record began with #1111)` };
  return { export: settled(outcomes.export), send: settled(outcomes.send), unrecorded: null };
}

/** A `running` attempt whose process is gone was killed mid-run: interrupted, never running for good (#1126). @param {Row | undefined} entry */
function settled(entry) {
  if (!entry) return null;
  const { pid, ...attempt } = entry;
  return attempt.outcome === 'running' && !(Number.isInteger(pid) && pid > 0 && running(pid)) ? { ...attempt, outcome: 'interrupted' } : attempt;
}

/** @param {{ home?: string, deployment?: string | null }} [o] */
export const outboxDir = ({ home = os.homedir(), deployment = deploymentOf() } = {}) => path.join(home, STATE_HOME, 'telemetry', deployment ?? FIRST);

const PAIRS = new Map([
  ['tests_start', ['tests_end', 'tests']],
  ['review_start', ['review_landed', 'review']],
]);

/** Spans pair by the event id without its stage, as v_car_stages does; per PR, summed over the car's. @param {Row[]} events @param {Row[]} prs */
function stagesOf(events, prs) {
  /** @type {Record<string, number[]>} */
  const spans = { tests: [], review: [], merged_to_live: [], live_to_verified: [] };
  const pairOf = (/** @type {Row} */ e) => String(e.event_id).replaceAll(`:${e.stage}`, ':');
  for (const p of prs) {
    const mine = events.filter((e) => String(e.pr) === String(p.pr));
    const first = (/** @type {string} */ stage, pick = (/** @type {Row} */ _e) => true) => Math.min(...mine.filter((e) => e.stage === stage && pick(e)).map((e) => bqMs(e.ts) ?? Infinity));
    const productLive = first('live', (e) => isProductLive(e));
    const live = Number.isFinite(productLive) ? productLive : first('live');
    for (const start of mine) {
      const [stage, span] = PAIRS.get(start.stage) ?? [];
      const end = mine.find((e) => e.stage === stage && pairOf(e) === pairOf(start));
      if (span && end) spans[span].push(Number(bqMs(end.ts)) - Number(bqMs(start.ts)));
    }
    spans.merged_to_live.push(live - first('merged'));
    spans.live_to_verified.push(first('production_verified') - live);
  }
  return Object.fromEntries(Object.entries(spans).map(([k, ms]) => [k, total(ms.filter((v) => Number.isFinite(v) && v >= 0).map((v) => Math.round(v / 1000)))]));
}

/**
 * @param {Car} car
 * @param {{ salt: string, setup: Record<string, string | null> }} o
 */
function envelopeOf(car, { salt, setup }) {
  const { prs } = car;
  const last = Math.max(...prs.map((p) => bqMs(p.merged_at) ?? -Infinity));
  const opened = Math.min(...prs.map((p) => bqMs(p.opened_at) ?? Infinity));
  // Lines NULL, never a guess, until every merged PR has its diff and every changed code file its comment and blank counts.
  const recorded = prs.every((p) => car.diffs.some((d) => String(d.pr) === String(p.pr)));
  const code = car.diffs.filter((d) => sizeClass(d.path) === 'code');
  const lines = (/** @type {'additions' | 'deletions'} */ side) => {
    const unread = code.some((d) => Number(n(d[side])) > 0 && (n(d[`comment_${side}`]) == null || n(d[`blank_${side}`]) == null));
    return recorded && !unread ? code.reduce((s, d) => s + Number(n(d[side])) - Number(n(d[`comment_${side}`])) - Number(n(d[`blank_${side}`])), 0) : null;
  };
  const rounds = prs.map((p) => Math.max(0, ...car.reviews.filter((r) => String(r.pr) === String(p.pr) && r.round != null).map((r) => Number(r.round))));
  const tests = car.tests.filter((t) => !bool(t.coverage_build) && !bool(t.dirty));
  const newest = tests.at(-1);
  const version = car.events.filter((e) => e.rt_version != null).sort((a, b) => Number(bqMs(a.ts)) - Number(bqMs(b.ts))).at(-1)?.rt_version;
  const lead = Math.round((last - opened) / 1000);
  const sameRun = (/** @type {Row} */ r, /** @type {Row} */ f) => String(r.pr) === String(f.pr) && r.head === f.head && r.reviewer === f.reviewer && bqMs(r.train_run_at) === bqMs(f.train_run_at);
  // As review_runs_facts counts them: a finding older than its review's newest row is a re-run's leftover.
  const findings = car.findings.filter((f) => f.kind === 'kept' && car.reviews.some((r) => sameRun(r, f) && Number(bqMs(f.recorded_at)) >= Number(bqMs(r.recorded_at))));
  const envelope = {
    v: FIELDS.v,
    kind: FIELDS.kind,
    rt_version: sentVersion(version),
    day: new Date(last).toISOString().slice(0, 10),
    car_key: carKey(salt, car.repo, car.key),
    setup,
    car: {
      prs: prs.length,
      code_added: lines('additions'),
      code_deleted: lines('deletions'),
      files: recorded ? car.diffs.length : null,
      lead_seconds: Number.isFinite(lead) && lead >= 0 ? lead : null,
      developer_model: closed(one(prs.map((p) => p.developer_model)), 'model'),
      developer_effort: closed(one(prs.map((p) => p.developer_effort)), 'effort'),
      review_rounds: rounds.reduce((a, b) => a + b, 0),
    },
    reviews: car.reviews.map((r) => ({
      reviewer: closed(r.reviewer, 'reviewer'),
      model: closed(r.model, 'model'),
      effort: closed(r.effort, 'effort'),
      level: r.round == null ? 'train' : 'car',
      gate: closed(gateWord(r.gate), 'gate'),
      ...Object.fromEntries(REVIEW_NUMBERS.map((k) => [k, n(r[k])])),
      cost_usd: usd(n(r.cost_usd)),
      billing: closed(r.billing, 'billing'),
      harness: closed(r.harness, 'harness'),
      late: bool(r.late),
    })),
    findings: { by_severity: counts(findings.map((f) => f.severity), 'severity'), by_verdict: counts(findings.map((f) => f.verdict), 'verdict') },
    tests: {
      runs: tests.length,
      verdicts: counts(tests.map((t) => t.verdict), 'test_verdict'),
      tests_total: n(newest?.tests_total),
      tests_failed: total(tests.map((t) => n(t.tests_failed))),
      run_seconds: total(tests.map((t) => n(t.run_seconds))),
      cost_usd: usd(total(tests.map((t) => n(t.cost_usd)))),
      scope: closed(newest?.scope, 'scope'),
      files_selected: n(newest?.files_selected),
    },
    // A GO's waited_s is the whole wait before it; a WAIT's is the same wait so far.
    gate: { runs: car.gates.length, waits: car.gates.filter((g) => g.verdict === 'WAIT').length, waited_s: total(car.gates.filter((g) => g.verdict === 'GO').map((g) => n(g.waited_s))) },
    stages: stagesOf(car.events, prs),
    costs: Object.fromEntries(['review', 'test', 'session'].map((k) => [`${k}_usd`, usd(whole(prs.map((p) => n(car.costs.find((c) => String(c.pr) === String(p.pr))?.[`${k}_cost_usd`]))))])),
    errors: counts(errorCodes(car, tests), 'error_code'),
  };
  // #1051: a ride an older copy recorded in part has unmeasured zeros, so it goes as v 1, whose errors the receiver stores as NULL.
  return car.events.length && car.events.every((e) => recordsErrors(e.rt_version)) ? envelope : asVersion(envelope, 1);
}

/** Closed identifiers only, from the journal's structured facts, never a reason's words; one off the list is other. @param {Car} car @param {Row[]} tests the car's own runs */
const errorCodes = (car, tests) => [
  ...car.gates.filter((g) => g.verdict === 'STOP').map((g) => (g.stop_check == null ? null : `gate_${g.stop_check}`)),
  ...tests.filter((t) => t.verdict === 'FAILED').map(() => 'test_failed'),
  ...car.reviews.filter((r) => gateWord(r.gate) === 'FAIL').map(() => 'review_fail'),
  ...car.events.filter((e) => e.stage === 'queue_stopped').map((e) => (e.detail == null ? null : `queue_${e.detail}`)),
];

/** @typedef {{ out: string[], lists: Record<string, string[]> }} Checked */
/** @typedef {(spec: any, value: unknown, lists: Record<string, string[]>) => string | null} Leaf */

/** @type {Leaf} */
const numberProblem = (spec, value) => {
  if (typeof value !== 'number' || !Number.isFinite(value) || (spec.type === 'integer' && !Number.isInteger(value))) return `is not ${spec.type === 'integer' ? 'an integer' : 'a number'}`;
  return value >= spec.min && value <= spec.max ? null : `is outside ${spec.min}..${spec.max}`;
};

/** @type {Leaf} */
const stringProblem = (spec, value, lists) => {
  if (typeof value !== 'string') return 'is not a string';
  const list = lists[spec.list];
  const ok = spec.list ? Array.isArray(list) && [...list, OTHER].includes(value) : typeof spec.pattern === 'string' && new RegExp(spec.pattern).test(value);
  if (ok) return null;
  return spec.list ? `is not in its list (${spec.list})` : 'does not match its pattern';
};

/** @type {Map<unknown, Leaf>} */
const LEAVES = new Map([
  ['const', (spec, value) => (value === spec.value ? null : `is not ${JSON.stringify(spec.value)}`)],
  ['integer', numberProblem],
  ['number', numberProblem],
  ['boolean', (_spec, value) => (typeof value === 'boolean' ? null : 'is not a boolean')],
  ['string', stringProblem],
]);

/** @param {any} spec @param {unknown} value @param {string} at @param {Checked} checked */
function check(spec, value, at, checked) {
  if (value === null && spec.null === true) return;
  const bad = (/** @type {string} */ why) => checked.out.push(`${at || 'envelope'}: ${why}`);
  const leaf = LEAVES.get(spec.type);
  if (leaf) {
    const why = leaf(spec, value, checked.lists);
    if (why) bad(why);
  } else if (spec.type === 'counts') check({ type: 'object', fields: Object.fromEntries([...(checked.lists[spec.list] ?? []), OTHER].map((k) => [k, { type: 'integer', min: 0, max: spec.max }])) }, value, at, checked);
  else if (spec.type === 'array') checkArray(spec, value, at, checked);
  else if (spec.type !== 'object') bad(`has no type ${String(spec.type)}`);
  else if (value == null || typeof value !== 'object' || Array.isArray(value)) bad('is not an object');
  else checkFields(spec, /** @type {Row} */ (value), at, checked);
}

/** @param {any} spec @param {unknown} value @param {string} at @param {Checked} checked */
function checkArray(spec, value, at, checked) {
  if (!Array.isArray(value)) return void checked.out.push(`${at || 'envelope'}: is not a list`);
  if (!(value.length <= spec.max)) checked.out.push(`${at || 'envelope'}: holds more than ${spec.max}`);
  value.forEach((item, i) => check(spec.items, item, `${at}[${i}]`, checked));
}

/** @param {any} spec @param {Row} value @param {string} at @param {Checked} checked */
function checkFields(spec, value, at, checked) {
  const name = (/** @type {string} */ key) => (at ? `${at}.${key}` : key);
  for (const key of Object.keys(value)) if (!Object.hasOwn(spec.fields, key)) checked.out.push(`${name(JSON.stringify(key.slice(0, 40)))}: is no field of fields.json`);
  for (const [key, field] of Object.entries(spec.fields)) {
    if (Object.hasOwn(value, key)) check(field, value[key], name(key), checked);
    else checked.out.push(`${name(key)}: is missing`);
  }
}

/** @param {Row} spec @param {number} v @returns {Row} */
const within = (spec, v) => {
  if (spec.items) return { ...spec, items: within(spec.items, v) };
  if (!spec.fields) return spec;
  return { ...spec, fields: Object.fromEntries(Object.entries(spec.fields).filter(([, f]) => (f.since ?? 1) <= v).map(([k, f]) => [k, within(f, v)])) };
};

/** Wire version `v` as it was sent: the fields and list values there at `v`. @param {number} v @returns {{ fields: Record<string, Row>, lists: Record<string, string[]> }} */
export function profileOf(v) {
  /** @type {Record<string, Record<string, number>>} */
  const since = FIELDS.values_since ?? {};
  const lists = Object.fromEntries(Object.entries(FIELDS.lists).map(([name, values]) => [name, values.filter((/** @type {string} */ x) => (since[name]?.[x] ?? 1) <= v)]));
  const { fields } = within({ fields: FIELDS.fields }, v);
  fields.v = { type: 'const', value: v };
  return { fields, lists };
}

/** By the envelope's own v, every field its profile names, with its type, bounds and list, and no other; never echoes a value. @param {unknown} envelope @returns {string[]} the problems, none for a valid one */
export function validateTelemetry(envelope) {
  const v = envelope != null && typeof envelope === 'object' ? /** @type {Row} */ (envelope).v : FIELDS.v;
  if (!FIELDS.supported.includes(v)) return [`v: is not a supported version (${FIELDS.supported.join(', ')})`];
  /** @type {string[]} */
  const out = [];
  const { fields, lists } = profileOf(v);
  check({ type: 'object', fields }, envelope, '', { out, lists });
  return out;
}

/** A field the sender's profile lacks: unknown, every key of its counts null, never a measured 0 (#956 G14). @param {Row} spec @returns {unknown} */
const unknown = (spec) => {
  if (spec.type === 'counts') return Object.fromEntries([...FIELDS.lists[spec.list], OTHER].map((k) => [k, null]));
  if (spec.type === 'object') return Object.fromEntries(Object.entries(spec.fields).map(([k, f]) => [k, unknown(f)]));
  return spec.type === 'array' ? [] : null;
};

/** @param {Row} spec @param {unknown} value @param {number} v the sender's @returns {unknown} */
const filled = (spec, value, v) => {
  if ((spec.since ?? 1) > v) return unknown(spec);
  const given = /** @type {Row} */ (value ?? {});
  if (spec.type === 'counts') return Object.fromEntries([...FIELDS.lists[spec.list], OTHER].map((k) => [k, given[k] ?? 0]));
  if (spec.type === 'object') return Object.fromEntries(Object.entries(spec.fields).map(([k, f]) => [k, filled(f, given[k], v)]));
  if (spec.type === 'array') return (Array.isArray(value) ? value : []).map((item) => filled(spec.items, item, v));
  return value === undefined ? null : value;
};

/** A valid envelope of any supported v in the current shape: a field its v lacks reads null, a counts key its list gained since 0. @param {Row} envelope @returns {Row} */
export const normalizeTelemetry = (envelope) => /** @type {Row} */ (filled({ type: 'object', fields: FIELDS.fields }, envelope, Number(envelope.v ?? FIELDS.v)));

/** @param {Row} spec @param {unknown} value @param {Record<string, string[]>} lists @returns {unknown} */
const shaped = (spec, value, lists) => {
  if (value == null) return value;
  if (spec.type === 'string' && spec.list) return lists[spec.list].includes(String(value)) ? value : OTHER;
  if (spec.type === 'array') return /** @type {unknown[]} */ (value).map((item) => shaped(spec.items, item, lists));
  if (spec.type === 'counts') return Object.fromEntries([...lists[spec.list], OTHER].map((k) => [k, /** @type {Row} */ (value)[k] ?? 0]));
  if (spec.type !== 'object') return value;
  return Object.fromEntries(Object.entries(spec.fields).filter(([k]) => Object.hasOwn(/** @type {Row} */ (value), k)).map(([k, f]) => [k, shaped(f, /** @type {Row} */ (value)[k], lists)]));
};

/** The envelope as wire version `v` sends it, never newer than its own: the fields and list values there at `v`. @param {Row} envelope @param {number} v @returns {Row} */
function asVersion(envelope, v) {
  const to = Math.min(v, Number(envelope.v));
  if (to === envelope.v) return envelope;
  const { fields, lists } = profileOf(to);
  return { .../** @type {Row} */ (shaped({ type: 'object', fields }, envelope, lists)), v: to };
}

/** @param {boolean} cloudOff */
export const setupOf = (cloudOff) => ({ journal: cloudOff ? 'sqlite' : 'bigquery', tests: cloudOff ? 'local' : 'cloud', os: closed(platformOf(), 'os') });
/** What --sample prints, byte for byte: no journal is read and no salt is made. @param {Record<string, string | null>} setup */
export const sampleText = (setup) => `${JSON.stringify(envelopeOf(readData('sample-car.json'), { salt: SAMPLE_SALT, setup }), null, 2)}\n`;

const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;
const CAR_FILE = /^telemetry-car\.[0-9a-f]{64}\.json$/;
export const RECEIPTS = 'receipts.jsonl';
/** The station's scheduling stamp (ingest.mjs telemetryLine): when it last started an export and a send, never their outcome. */
export const STAMP = 'stamp';
/** #1111: each mode's newest attempt and outcome, as recorded() keeps them. */
export const OUTCOMES = 'outcomes.json';
const OFF = "RT_TELEMETRY is off, so nothing is sent: the wizard's telemetry step, or RT_TELEMETRY=on in rational-trains.env, turns it on";
const NO_RECEIVER = 'no receiver named (RT_TELEMETRY_URL)';
/** @param {number | null} status */
const waits = (status) => status == null || status === 429 || status >= 500;
/** @param {string} text */
const parsed = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** @typedef {{ settings: import('../lib/settings.mjs').Settings, home: string, now: number, fetchImpl: typeof fetch, wire?: number }} Ctx */
/** @typedef {{ version: string | null, supported: number[] }} Health */
/** @typedef {{ code: number, lines: string[] }} Done */

/** @param {string} file @returns {string | null} */
const tokenIn = (file) => {
  const token = readIfThere(file)?.trim();
  return token && TOKEN_SHAPE.test(token) ? token : null;
};

/** Mode 600 from its first byte, renamed over the old one. @param {string} file @param {string} token */
function putToken(file, token) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const part = `${file}.${process.pid}.part`;
  try {
    fs.writeFileSync(part, `${token}\n`, { mode: 0o600 });
    fs.renameSync(part, file);
  } finally {
    fs.rmSync(part, { force: true });
  }
}

/** A receiver from before #956 names no `supported`: it takes v 1. @param {Pick<Ctx, 'settings' | 'fetchImpl'>} c @returns {Promise<Health | null>} null: no answer */
async function receiverHealth({ settings, fetchImpl }) {
  const url = settings.get('telemetryUrl');
  if (!url || !String(url).startsWith('https://')) return null;
  try {
    const res = await fetchImpl(`${url}health`, { redirect: 'error', signal: AbortSignal.timeout(15_000) });
    const json = res.status === 200 ? await res.json().catch(() => null) : null;
    if (json?.ok !== true) return null;
    return { version: isSystemRelease(json.version) ? json.version : null, supported: Array.isArray(json.supported) ? json.supported.filter(Number.isInteger) : [1] };
  } catch {
    return null;
  }
}

/** The newest version both sides take; 1 when the health does not answer or names none, as every receiver takes it (#956 D4). @param {Health | null} health */
const wireOf = (health) => Math.max(1, ...FIELDS.supported.filter((/** @type {number} */ v) => health?.supported.includes(v)));

/** A 5xx, a 429 or no answer is a wait, never a refusal: the daily send registers first. @param {Ctx} c @returns {Promise<{ outcome: 'registered' | 'waits' | 'refused', line: string }>} */
export async function register({ settings, home, fetchImpl, wire }) {
  const url = settings.get('telemetryUrl');
  if (!url) return { outcome: 'refused', line: `not registered: ${NO_RECEIVER}` };
  const v = wire ?? wireOf(await receiverHealth({ settings, fetchImpl }));
  const body = JSON.stringify({ v, rt_version: sentVersion(rtVersion()), os: closed(platformOf(), 'os') });
  const answer = await httpsTransport({ url: `${url}register`, fetchImpl }).write('register', body);
  const token = answer.status === 201 ? answer.json?.token : null;
  const file = tokenFile({ home, deployment: settings.get('deployment') });
  if (typeof token === 'string' && TOKEN_SHAPE.test(token)) {
    putToken(file, token);
    return { outcome: 'registered', line: `registered: this machine's token is in ${file} (mode 600), never shown` };
  }
  if (waits(answer.status)) return { outcome: 'waits', line: 'registration waits: the receiver did not answer; the daily send registers first' };
  return { outcome: 'refused', line: `not registered: the receiver ${answer.status === 201 ? 'answered no token' : answer.words}` };
}

/** @param {Ctx} c @returns {Promise<Done>} */
async function revoke({ settings, home, fetchImpl }) {
  const file = tokenFile({ home, deployment: settings.get('deployment') });
  const token = tokenIn(file);
  if (!token) return { code: 0, lines: ['no token on this machine: nothing to revoke'] };
  const url = settings.get('telemetryUrl');
  if (!url) return { code: 1, lines: [`not revoked: ${NO_RECEIVER}`] };
  const answer = await httpsTransport({ url: `${url}revoke`, token, fetchImpl }).write('revoke', '{}');
  if (answer.status !== 200 && answer.status !== 401) return { code: 1, lines: [`not revoked: the receiver ${answer.words}; the token stays, for --revoke again`] };
  fs.rmSync(file, { force: true });
  const again = settings.get('telemetry') === 'on' ? ' (RT_TELEMETRY is on, so the next send registers again)' : '';
  return { code: 0, lines: [`${answer.status === 200 ? 'revoked' : 'the receiver knew the token no more'}; ${file} is removed${again}`] };
}

/** @param {Ctx} c @returns {Promise<Done>} */
async function reset(c) {
  const revoked = await revoke(c);
  if (revoked.code) return revoked;
  const deployment = c.settings.get('deployment');
  fs.rmSync(machineFile(c.home, deployment, 'salt'), { force: true });
  saltOf({ home: c.home, deployment });
  fs.rmSync(path.join(outboxDir({ home: c.home, deployment }), OUTCOMES), { force: true });
  const lines = [...revoked.lines, 'a new salt: every car has a new key from now on'];
  if (c.settings.get('telemetry') !== 'on') return { code: 0, lines: [...lines, `not registered: ${OFF}`] };
  const r = await register(c);
  return { code: r.outcome === 'registered' ? 0 : 1, lines: [...lines, r.line] };
}

/** 202 and 409 claim, 400 and 413 reject, 401 stops; anything else leaves it and the rest for the next day. @param {Ctx} c @returns {Promise<Done>} */
async function send(c) {
  const { settings, home, now } = c;
  const url = settings.get('telemetryUrl');
  if (!url) return { code: 1, lines: [`nothing sent: ${NO_RECEIVER}`] };
  const deployment = settings.get('deployment');
  const file = tokenFile({ home, deployment });
  const lines = [];
  const health = await receiverHealth(c);
  // A miss would send a v2 car as v1, and its claim would keep that copy for good: it waits, as a 5xx does.
  if (!health) return { code: 1, lines: ["nothing sent: the receiver's health did not answer; the outbox stays as it is, for the next day"] };
  const wire = wireOf(health);
  if (!tokenIn(file)) {
    const r = await register({ ...c, wire });
    lines.push(r.line);
    if (r.outcome !== 'registered') return { code: 1, lines: [...lines, 'nothing sent: the outbox stays as it is, for the next day'] };
  }
  const dir = outboxDir({ home, deployment });
  const box = folderTransport(dir);
  const post = httpsTransport({ url: `${url}cars`, token: tokenIn(file), fetchImpl: c.fetchImpl });
  const names = (await box.names()).filter((name) => CAR_FILE.test(name)).sort();
  /** @type {Record<string, number>} */
  const count = { 202: 0, 409: 0, same: 0, refused: 0 };
  let stopped = '';
  for (const [i, name] of names.entries()) {
    const sent = await sendCar(name, { box, post, dir, wire, now });
    if (sent.stop) {
      stopped = `stopped, ${names.length - i} left for the next day: ${sent.stop.status === 401 ? "this machine's token is unknown or revoked: --register" : `the receiver ${sent.stop.words}`}`;
      break;
    }
    if (sent.counted) count[sent.counted] += 1;
  }
  lines.push(sentLine(count, stopped, dir));
  return { code: stopped || count.refused ? 1 : 0, lines };
}

/** @param {Record<string, number>} count @param {string} stopped @param {string} dir */
function sentLine(count, stopped, dir) {
  const said = [count[202] && `${count[202]} taken`, count[409] && `${count[409]} taken before`, count.same && `${count.same} unchanged since taken, not sent again`, count.refused && `${count.refused} refused (${path.join(dir, REJECTED)})`, stopped].filter(Boolean);
  return said.length ? said.join(', ') : `nothing to send in ${dir}`;
}

/**
 * @param {string} name
 * @param {{ box: ReturnType<typeof folderTransport>, post: ReturnType<typeof httpsTransport>, dir: string, wire: number, now: number }} o
 * @returns {Promise<{ counted?: string, stop?: { status: number | null, words: string } }>} `counted` the count it adds to; none for an unreadable file
 */
async function sendCar(name, { box, post, dir, wire, now }) {
  const body = await box.read(name);
  if (body == null) return {};
  // An export rewrites every car of its window each day: one the receiver took as it is now is not posted again.
  if (readIfThere(path.join(dir, PROCESSED, name)) === body) {
    await box.claim(name);
    return { counted: 'same' };
  }
  const envelope = parsed(body);
  const problems = envelope == null ? ['not JSON'] : validateTelemetry(envelope);
  const answer = problems.length ? null : await post.write(name, JSON.stringify(asVersion(envelope, wire)));
  if (answer?.status === 202 || answer?.status === 409) {
    fs.appendFileSync(path.join(dir, RECEIPTS), `${JSON.stringify({ car_key: envelope.car_key, answer: answer.status, day: new Date(now).toISOString().slice(0, 10) })}\n`, { mode: 0o600 });
    await box.claim(name);
    return { counted: String(answer.status) };
  }
  if (!answer || answer.status === 400 || answer.status === 413) {
    await box.reject(name, answer ? `the receiver ${answer.words}` : `refused here: ${problems.slice(0, 5).join('; ')}`);
    return { counted: 'refused' };
  }
  return { stop: answer };
}

/** @type {Record<string, (c: Ctx) => Promise<Done>>} */
const SENDS = Object.freeze({
  register: async (c) => {
    const r = await register(c);
    return { code: r.outcome === 'registered' ? 0 : 1, lines: [r.line] };
  },
  revoke,
  reset,
  send,
});
const MODES = Object.freeze(['print', 'sample', 'export', 'health', ...Object.keys(SENDS)]);
const USAGE = 'usage: node rational-trains/quality/telemetry.mjs --print [--days 14] | --sample | --export [--days 14] | --register | --revoke [--root <product>] | --reset | --send | --health';

/** @typedef {{ out: (s: string) => void, err: (s: string) => void, now: number, home: string, env: NodeJS.ProcessEnv, fetchImpl: typeof fetch, by: 'cli' | 'schedule', clock: () => Date }} Run */

/** One mode's attempt and then its outcome, in the outbox (#1111); a write that fails is said, never a reason to stop. @param {string} dir @param {string} mode @param {Row} entry @param {Run['err']} err */
function recordOutcome(dir, mode, entry, err) {
  const file = path.join(dir, OUTCOMES);
  const part = `${file}.${process.pid}.part`;
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(part, `${JSON.stringify({ ...(parsed(readIfThere(file) ?? '') ?? {}), [mode]: entry })}\n`, { mode: 0o600 });
    fs.renameSync(part, file);
  } catch (error) {
    fs.rmSync(part, { force: true });
    err(`telemetry: its ${mode} outcome was not recorded (${/** @type {Error} */ (error).message})\n`);
  }
}

/**
 * An export's or a send's attempt and outcome, by the CLI or the station's schedule, kept for the status source (#1111).
 * @param {string} mode @param {string} dir @param {Run} r @param {() => Promise<{ code: number, line: string | null }>} work
 */
async function recorded(mode, dir, r, work) {
  const attempt = { attempted_at: new Date(r.now).toISOString(), finished_at: null, by: r.by, outcome: 'running', code: null, line: null };
  recordOutcome(dir, mode, { ...attempt, pid: process.pid }, r.err);
  const end = (/** @type {number} */ code, /** @type {string | null} */ line) => recordOutcome(dir, mode, { ...attempt, finished_at: r.clock().toISOString(), outcome: code ? 'failed' : 'ok', code, line }, r.err);
  try {
    const done = await work();
    end(done.code, done.line);
    return done.code;
  } catch (error) {
    end(1, String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0].slice(0, 300));
    throw error;
  }
}

/** @param {string} mode @param {string | null} root @param {Run} r */
async function sends(mode, root, r) {
  // #1107: the uninstall's revoke reads the product's settings, never this checkout's.
  const settings = root ? loadSettings({ env: r.env, root, repoRoot: root }) : loadSettings({ env: r.env });
  const consented = settings.get('telemetry') === 'on' || mode === 'revoke' || mode === 'reset';
  const work = async () => {
    const { code, lines } = consented ? await SENDS[mode]({ settings, home: r.home, now: r.now, fetchImpl: r.fetchImpl }) : { code: 1, lines: [OFF] };
    for (const line of lines) (code ? r.err : r.out)(`telemetry: ${line}\n`);
    return { code, line: lines.at(-1) ?? null };
  };
  return consented && mode === 'send' ? recorded(mode, outboxDir({ home: r.home, deployment: settings.get('deployment') }), r, work) : (await work()).code;
}

/** --print, --sample and --export: one envelope a car, printed or queued. @param {boolean} sample @param {boolean} queue @param {number} days @param {Run} r */
async function envelopes(sample, queue, days, r) {
  const setup = setupOf(!config().cloud);
  const cars = sample ? null : await readCars(days, r.now);
  const salt = cars?.length ? saltOf({ home: r.home }) : SAMPLE_SALT;
  const all = (cars ?? [readData('sample-car.json')]).map((car) => envelopeOf(car, { salt, setup }));
  const outbox = queue ? folderTransport(outboxDir({ home: r.home })) : null;
  let refused = 0;
  for (const envelope of all) if (!(await putEnvelope(envelope, outbox, r))) refused += 1;
  const none = all.length ? null : `no car merged in the last ${days} days`;
  if (none) r.err(`telemetry: ${none}\n`);
  const line = outbox ? `${all.length - refused} envelope(s) in ${outbox.where}, nothing sent` : null;
  if (line) r.out(`telemetry: ${line}\n`);
  return { code: refused ? 1 : 0, line: line ?? none };
}

/** @param {Row} envelope @param {ReturnType<typeof folderTransport> | null} outbox @param {Run} r @returns {Promise<boolean>} false: refused */
async function putEnvelope(envelope, outbox, r) {
  const problems = validateTelemetry(envelope);
  if (problems.length) {
    r.err(`telemetry: the envelope of car ${envelope.car_key} is refused, never ${outbox ? 'queued' : 'printed'}: ${problems.slice(0, 5).join('; ')}\n`);
    return false;
  }
  if (outbox) await outbox.write(`telemetry-car.${envelope.car_key}.json`, `${JSON.stringify(envelope, null, 2)}\n`);
  else r.out(`${JSON.stringify(envelope, null, 2)}\n`);
  return true;
}

/** @param {string[]} modes @param {number} days @param {Record<string, string | boolean | undefined>} values */
const misused = (modes, days, values) =>
  modes.length !== 1 || !Number.isInteger(days) || days < 1 || days > 366 || (values.days != null && !['print', 'export'].includes(modes[0])) || (values.root != null && (modes[0] !== 'revoke' || !values.root));

/** @param {NodeJS.ProcessEnv} env @param {typeof fetch} fetchImpl @param {Run['out']} out @param {Run['err']} err */
async function health(env, fetchImpl, out, err) {
  const answer = await receiverHealth({ settings: loadSettings({ env }), fetchImpl });
  if (answer) out(`${JSON.stringify(answer)}\n`);
  else err(`telemetry: the receiver's health did not answer (RT_TELEMETRY_URL)\n`);
  return answer ? 0 : 1;
}

/**
 * @param {string[]} argv
 * @param {{ out?: (s: string) => void, err?: (s: string) => void, now?: number, home?: string, env?: NodeJS.ProcessEnv, fetchImpl?: typeof fetch, by?: 'cli' | 'schedule', clock?: () => Date }} [o]
 */
export async function main(argv, { out = (s) => process.stdout.write(s), err = (s) => process.stderr.write(s), now = Date.now(), home = os.homedir(), env = process.env, fetchImpl = fetch, by = 'cli', clock = () => new Date() } = {}) {
  /** @type {Record<string, string | boolean | undefined>} */
  let values;
  try {
    ({ values } = parseArgs({ args: argv, options: { ...Object.fromEntries(MODES.map((m) => [m, { type: 'boolean' }])), days: { type: 'string' }, root: { type: 'string' } } }));
  } catch {
    values = {};
  }
  const days = Number(values.days ?? 14);
  const modes = MODES.filter((m) => values[m]);
  if (misused(modes, days, values)) {
    err(`${USAGE}\n`);
    return 64;
  }
  /** @type {Run} */
  const r = { out, err, now, home, env, fetchImpl, by, clock };
  if (modes[0] === 'health') return health(env, fetchImpl, out, err);
  if (Object.hasOwn(SENDS, modes[0])) return sends(modes[0], typeof values.root === 'string' ? path.resolve(values.root) : null, r);
  const work = () => envelopes(values.sample === true, values.export === true, days, r);
  return values.export ? recorded('export', outboxDir({ home }), r, work) : (await work()).code;
}

if (isMainModule(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => (process.exitCode = code),
    (error) => {
      process.stderr.write(`telemetry: ${error instanceof Error ? error.message.split('\n')[0] : error}\n`);
      process.exitCode = 1;
    },
  );
}
