#!/usr/bin/env node
// @ts-check
//   node rational-trains/quality/reliability.mjs --query [--train N ...]
//   node rational-trains/quality/reliability.mjs --from <the saved answer> [--dry-run]
// The team is kept out by its PostHog cohort, never by an address: no email is read here or written anywhere.
// A session is one page load (posthog-js keeps its id in memory), so the share is of page loads that met an exception.
import fs from 'node:fs';
import crypto from 'node:crypto';

import { append, gcloudToken, ofRepo, query, trainEventRow } from './journal.mjs';
import { readMoments } from './policy-moments.mjs';
import { isMain } from '../lib/main.mjs';
import { loadSettings, NONE, PRODUCT_FILE, ENV_FILE } from '../lib/settings.mjs';
import { bqIso, EPOCH_SECONDS } from '../lib/time.mjs';

/** @import { Input } from '../types/journal.generated.d.ts' */

export const PROJECT_SETTING = 'RT_POSTHOG_PROJECT_ID';

const WINDOW_DAYS = 7;
export const INTERNAL_COHORT = 'Internal / Test users';
export const STAGE = 'prod_reliability';
const KEY = 'window';
const SOURCE = 'reliability.mjs';
const DAY_MS = 86_400_000;
const HEADER = 'reading|md5';
const Q = '`{{project}}.{{dataset}}';

/** @typedef {{ train: number, from: string, to: string }} Window  from and to as ISO instants, UTC */
/** @typedef {{ n: number, project: number, train: number, from: string, until: string, sessions: number, exception_sessions: number, new_error_types: number }} Reading */

const md5 = (/** @type {string} */ text) => crypto.createHash('md5').update(text, 'utf8').digest('hex');

/**
 * @param {() => string | null} [get]
 * @returns {{ id: number, problem?: undefined, none?: undefined } | { id?: undefined, problem: string, none?: undefined } | { id?: undefined, problem?: undefined, none: true }}
 */
export function productProject(get = () => loadSettings().get('productPosthogProject')) {
  let value;
  try {
    value = get();
  } catch (error) {
    return { problem: String(/** @type {Error} */ (error)?.message ?? error) };
  }
  if (value === NONE) return { none: true };
  if (value == null) {
    return { problem: `${PROJECT_SETTING} is not set, so no reading is taken: name the product's PostHog project (its id, as the MCP's project-get prints it) in ${PRODUCT_FILE}, or in ${ENV_FILE} for this machine alone.` };
  }
  return { id: Number(value) };
}

// A date string with no zone is UTC's, as BigQuery and HogQL write them, never the machine's own.
export function instant(/** @type {unknown} */ v) {
  if (v == null || v === '') return null;
  const text = String(v).trim();
  if (EPOCH_SECONDS.test(text)) return bqIso(text);
  return bqIso(/[zZ]|[+-]\d\d:?\d\d$/.test(text) ? text.replace(' ', 'T') : `${text.replace(' ', 'T')}Z`);
}

export const hogTime = (/** @type {string} */ iso) => new Date(iso).toISOString().slice(0, 19).replace('T', ' ');

/**
 * `only` names trains to read whatever their reading says (still released, still from `measuredFrom`, the deployment's
 * reliability_from ruling: before it nobody was marked internal; none, no train is left out for it).
 * @param {{ train_issue: unknown, released_at: unknown }[]} released
 * @param {{ train_issue: unknown, ts: unknown }[]} readings
 * @param {{ only?: number[], measuredFrom?: string | null }} [opts]
 * @returns {Window[]}
 */
export function dueWindows(released, readings, { only = [], measuredFrom = null } = {}) {
  const readUntil = new Map(readings.map((r) => [Number(r.train_issue), instant(r.ts)]));
  /** @type {Window[]} */
  const out = [];
  for (const r of released) {
    const train = Number(r.train_issue);
    const from = instant(r.released_at);
    if (!Number.isInteger(train) || !from || (measuredFrom != null && from < measuredFrom)) continue;
    const to = new Date(Date.parse(from) + WINDOW_DAYS * DAY_MS).toISOString();
    const until = readUntil.get(train);
    const closed = until != null && Date.parse(until) >= Date.parse(to) - 60_000;
    if (only.length ? only.includes(train) : !closed) out.push({ train, from, to });
  }
  return out.sort((a, b) => a.from.localeCompare(b.from) || a.train - b.train);
}

const population = () => `properties.environment = 'production' AND NOT (person_id IN COHORT '${INTERNAL_COHORT}')`;

/**
 * The counts are left-joined to the windows, so every train named gets its row, an empty population too. An issue's
 * first exception is looked for over its WHOLE history, no date floor: from the floor, an issue seen on 10-07 and
 * again on 10-10 would be new for a train released on 10-09.
 * @param {Window[]} windows
 * @param {{ measuredFrom?: string | null }} [opts]  with no ruling, the first window's start is the floor
 */
export function buildQuery(windows, { measuredFrom = null } = {}) {
  if (!windows.length) throw new Error('no train to read');
  const list = windows.map((w) => `(${w.train}, toDateTime('${hogTime(w.from)}', 'UTC'))`).join(', ');
  const floor = `toDateTime('${hogTime(measuredFrom ?? windows.map((w) => w.from).sort()[0])}', 'UTC')`;
  return [
    'SELECT reading, lower(hex(MD5(reading))) AS md5',
    'FROM (',
    '    SELECT ws.train AS train, concat(',
    `        '{"n":', toString(count() OVER ()),`,
    `        ',"project":', ifNull(toString(ws.project), 'null'),`,
    `        ',"train":', toString(ws.train),`,
    `        ',"from":', toJSONString(toString(toTimeZone(ws.from_at, 'UTC'))),`,
    `        ',"until":', toJSONString(toString(toTimeZone(ws.until_at, 'UTC'))),`,
    `        ',"sessions":', toString(ifNull(c.sessions, 0)),`,
    `        ',"exception_sessions":', toString(ifNull(c.exception_sessions, 0)),`,
    `        ',"new_error_types":', toString(ifNull(c.new_error_types, 0)), '}'`,
    '    ) AS reading',
    '    FROM (',
    '        SELECT',
    '            tupleElement(w, 1) AS train,',
    '            tupleElement(w, 2) AS from_at,',
    `            least(now(), tupleElement(w, 2) + INTERVAL ${WINDOW_DAYS} DAY) AS until_at,`,
    `            (SELECT any(team_id) FROM events WHERE timestamp >= ${floor}) AS project`,
    `        FROM (SELECT arrayJoin([${list}]) AS w)`,
    '    ) AS ws',
    '    LEFT JOIN (',
    '        SELECT',
    '            tupleElement(w, 1) AS train,',
    '            tupleElement(w, 2) AS from_at,',
    `            least(now(), tupleElement(w, 2) + INTERVAL ${WINDOW_DAYS} DAY) AS until_at,`,
    '            uniqIf(sid, ts >= from_at AND ts < until_at) AS sessions,',
    "            uniqIf(sid, ts >= from_at AND ts < until_at AND event = '$exception') AS exception_sessions,",
    "            uniqIf(issue, ts >= from_at AND ts < until_at AND event = '$exception' AND issue IS NOT NULL AND first_at >= from_at) AS new_error_types",
    '        FROM (',
    '            SELECT e.sid AS sid, e.event AS event, e.issue AS issue, e.ts AS ts, f.first_at AS first_at',
    '            FROM (',
    '                SELECT',
    '                    properties.$session_id AS sid,',
    '                    event,',
    '                    properties.$exception_issue_id AS issue,',
    '                    timestamp AS ts',
    '                FROM events',
    `                WHERE ${population()} AND timestamp >= ${floor}`,
    '            ) AS e',
    '            LEFT JOIN (',
    '                SELECT properties.$exception_issue_id AS issue, min(timestamp) AS first_at',
    '                FROM events',
    `                WHERE ${population()} AND event = '$exception' AND properties.$exception_issue_id IS NOT NULL`,
    '                GROUP BY issue',
    '            ) AS f ON e.issue = f.issue',
    '        )',
    `        ARRAY JOIN [${list}] AS w`,
    '        GROUP BY w',
    '    ) AS c ON ws.train = c.train',
    ')',
    'ORDER BY train',
  ].join('\n');
}

const count = (/** @type {unknown} */ v) => Number.isInteger(v) && Number(v) >= 0;

/**
 * @param {string} text
 * @param {{ project: number }} expected
 * @returns {{ readings: Reading[], problems: string[], foreign: string | null }}
 */
export function parseAnswer(text, { project }) {
  /** @type {Reading[]} */
  const readings = [];
  /** @type {string[]} */
  const problems = [];
  /** @type {Set<string>} */
  const others = new Set();
  String(text)
    .split(/\r?\n/)
    .forEach((raw, index) => {
      const line = raw.trim();
      if (!line || line === HEADER) return;
      const where = `line ${index + 1}`;
      const match = /^(\{.*\})\|([0-9a-f]{32})$/.exec(line);
      if (!match) return void problems.push(`${where} is not a row of the answer (a JSON object, a "|" and its 32-character MD5)`);
      const [, body, sum] = match;
      if (md5(body) !== sum) return void problems.push(`${where} does not match its MD5: the row was changed or cut while it was copied`);
      let row;
      try {
        row = JSON.parse(body);
      } catch (error) {
        return void problems.push(`${where} is not JSON (${/** @type {Error} */ (error).message})`);
      }
      if (!Number.isInteger(project) || row?.project !== project) return void others.add(row?.project == null ? 'none named' : JSON.stringify(row.project).slice(0, 40));
      const shaped =
        Number.isInteger(row?.n) && Number.isInteger(row.train) && row.train > 0 && instant(row.from) && instant(row.until) &&
        count(row.sessions) && count(row.exception_sessions) && count(row.new_error_types) && row.exception_sessions <= row.sessions;
      if (!shaped) return void problems.push(`${where} is not a reading (n, train, from, until, sessions, exception_sessions <= sessions, new_error_types)`);
      readings.push(row);
    });
  const foreign = others.size ? `the answer comes from PostHog project ${[...others].join(', ')}, and ${PROJECT_SETTING} is ${project}: the PostHog MCP's active project is another one. Make ${project} the active project (the MCP's switch-project), then run --query again` : null;
  if (foreign) problems.unshift(foreign);
  if (!problems.length) {
    const ns = [...new Set(readings.map((r) => r.n))];
    if (!readings.length) problems.push('the answer holds no row');
    else if (ns.length > 1) problems.push(`the rows disagree about how many there are (${ns.join(', ')}): two answers were mixed`);
    else if (ns[0] !== readings.length) problems.push(`the answer has ${ns[0]} rows and the file holds ${readings.length}: some were not copied`);
    const seen = new Set();
    for (const r of readings) {
      if (seen.has(r.train)) problems.push(`train #${r.train} is in the file twice`);
      seen.add(r.train);
    }
  }
  return { readings, problems, foreign };
}

// NULL with no session to divide by, never 0.
export const sharePct = (/** @type {number} */ withException, /** @type {number} */ sessions) => (sessions > 0 ? Math.round((withException / sessions) * 10_000) / 100 : null);

// An empty window measured nothing: NULL, never a 0 the next train would be marked worse against.
export const newTypes = (/** @type {number} */ count, /** @type {number} */ sessions) => (sessions > 0 ? count : null);

// Rounded down, so a reading short of the window never says "7.0 of 7" while the scorecard says "window open".
export function daysRead(/** @type {number} */ days) {
  if (days >= WINDOW_DAYS - 60 / 86_400) return WINDOW_DAYS.toFixed(1);
  return (Math.floor(days * 10 + 1e-9) / 10).toFixed(1);
}

/**
 * train_events_latest keeps the newest write, so a reading ending before the `stored` one (an old answer) is refused.
 * @param {Reading[]} readings
 * @param {{ train_issue: unknown, released_at: unknown }[]} released
 * @param {{ recordedAt?: string, stored?: { train_issue: unknown, ts: unknown }[] }} [opts]
 */
export function readingRows(readings, released, { recordedAt = new Date().toISOString(), stored = [] } = {}) {
  const releasedAt = new Map(released.map((r) => [Number(r.train_issue), instant(r.released_at)]));
  const readUntil = new Map(stored.map((r) => [Number(r.train_issue), instant(r.ts)]));
  /** @type {Input<'train_events'>[]} */
  const rows = [];
  /** @type {string[]} */
  const problems = [];
  for (const r of readings) {
    const release = releasedAt.get(r.train);
    const [from, until] = [/** @type {string} */ (instant(r.from)), /** @type {string} */ (instant(r.until))];
    if (!release) {
      problems.push(`train #${r.train} has no release in the journal: nothing to measure from`);
      continue;
    }
    if (hogTime(release) !== hogTime(from)) {
      problems.push(`train #${r.train}'s reading starts at ${from}, and its release was at ${release}: run --query again`);
      continue;
    }
    const days = (Date.parse(until) - Date.parse(from)) / DAY_MS;
    if (days < 0 || days > WINDOW_DAYS + 1 / 1440) {
      problems.push(`train #${r.train}'s reading ends at ${until}, outside its ${WINDOW_DAYS} days from ${from}`);
      continue;
    }
    const before = readUntil.get(r.train);
    if (before && Date.parse(until) < Date.parse(before) - 1000) {
      problems.push(`train #${r.train}'s reading ends at ${until}, before the one the journal holds (to ${before}): an old answer, run --query again`);
      continue;
    }
    const row = trainEventRow({
      train: r.train,
      stage: STAGE,
      key: KEY,
      ts: until,
      detail: `${r.exception_sessions} of ${r.sessions} session${r.sessions === 1 ? '' : 's'} with an exception; ${daysRead(days)} of ${WINDOW_DAYS} days read`,
      exceptionSessionPct: sharePct(r.exception_sessions, r.sessions),
      newErrorTypes: newTypes(r.new_error_types, r.sessions),
      source: SOURCE,
      recordedAt,
    });
    rows.push(row);
  }
  return { rows, problems };
}

export async function readJournal({ token = gcloudToken(), queryImpl = query } = {}) {
  const [released, readings, moments] = await Promise.all([
    queryImpl(`SELECT train_issue, released_at FROM ${Q}.v_train_scorecard\` WHERE released AND released_at IS NOT NULL AND ${ofRepo()}`, { token, from: 'write' }),
    queryImpl(`SELECT train_issue, ts FROM ${Q}.train_events_latest\` WHERE stage = '${STAGE}' AND ${ofRepo()}`, { token, from: 'write' }),
    readMoments({ token, queryImpl }),
  ]);
  return { released, readings, measuredFrom: moments.reliability_from ?? null };
}

const USAGE = `usage:
  node rational-trains/quality/reliability.mjs --query [--train N ...]
      prints the HogQL to run through the PostHog MCP's execute-sql (truncate: false),
      for every released train whose 7 days have not been read whole (or the trains named)
  node rational-trains/quality/reliability.mjs --from <the saved answer> [--dry-run]
      writes the readings into the journal (train_events, stage ${STAGE});
      --dry-run prints the rows and writes nothing

The answer is saved as printed: the "${HEADER}" line and one row per line. Each row names its PostHog
project, and a row from any project but ${PROJECT_SETTING}'s is refused.
exit 0: done, or ${PROJECT_SETTING}=none (no PostHog project, nothing to read); 1: the journal could not be read or written; 2: ${PROJECT_SETTING} unset, nothing to do,
or the file is not a whole answer from the product's project.`;

/** Why no window is due: the trains named are not, or every released train is read. @param {number[]} only @param {string | null | undefined} measuredFrom */
const noneDue = (only, measuredFrom) =>
  `== reliability: no train is due a reading${only.length ? ` among ${only.map((n) => `#${n}`).join(', ')} (released${measuredFrom ? ` on or after ${measuredFrom.slice(0, 10)}` : ''}?)` : ': every released train has its 7 days read'}`;

/**
 * @param {string[]} argv
 * @param {{ out?: (line: string) => void, err?: (line: string) => void, journal?: typeof readJournal, appendImpl?: typeof append, token?: () => string, now?: () => string, project?: typeof productProject }} [deps]
 */
export async function main(argv, { out = console.log, err = console.error, journal = readJournal, appendImpl = append, token = gcloudToken, now = () => new Date().toISOString(), project = productProject } = {}) {
  const values = (/** @type {string} */ flag) => argv.flatMap((a, i) => (a === flag && argv[i + 1] != null ? [argv[i + 1]] : []));
  if (argv.includes('--help') || argv.includes('-h')) {
    out(USAGE);
    return 0;
  }
  const file = values('--from')[0];
  if (!argv.includes('--query') && !file) {
    err(USAGE);
    return 2;
  }
  const own = project();
  if (own.none) {
    err(`== reliability: ${PROJECT_SETTING} is none: the product has no PostHog project, so there is no reading to take, nothing to do`);
    return 0;
  }
  if (own.problem != null) {
    err(`!! reliability: ${own.problem}`);
    return 2;
  }
  let state;
  try {
    state = await journal({ token: token() });
  } catch (error) {
    err(`!! reliability: the journal could not be read (${String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0].slice(0, 200)})`);
    return 1;
  }
  if (argv.includes('--query')) {
    const only = values('--train').map(Number).filter((n) => Number.isInteger(n) && n > 0);
    const { measuredFrom } = state;
    const windows = dueWindows(state.released, state.readings, { only, measuredFrom });
    if (!windows.length) {
      err(noneDue(only, measuredFrom));
      return 2;
    }
    err(`== reliability: ${windows.length} train${windows.length === 1 ? '' : 's'} to read: ${windows.map((w) => `#${w.train}`).join(', ')}. Check first that the PostHog MCP's active project is ${own.id} (project-get, no id; else switch-project), then run this through its execute-sql with truncate: false, word for word:`);
    out(buildQuery(windows, { measuredFrom }));
    return 0;
  }
  let text;
  try {
    text = fs.readFileSync(/** @type {string} */ (file), 'utf8');
  } catch (error) {
    err(`!! reliability: cannot read ${file} (${/** @type {NodeJS.ErrnoException} */ (error).code ?? /** @type {Error} */ (error).message})`);
    return 2;
  }
  const parsed = parseAnswer(text, { project: /** @type {number} */ (own.id) });
  if (parsed.foreign) {
    err(`!! reliability: nothing written, ${file} is not the product's: ${parsed.foreign}.`);
    return 2;
  }
  if (parsed.problems.length) {
    err(`!! reliability: ${file} is not a whole answer. Run the query again and save its answer as printed; never edit a row.`);
    for (const p of parsed.problems) err(`   - ${p}`);
    return 2;
  }
  const { rows, problems } = readingRows(parsed.readings, state.released, { recordedAt: now(), stored: state.readings });
  if (problems.length) {
    err('!! reliability: nothing written, these readings do not fit the journal:');
    for (const p of problems) err(`   - ${p}`);
    return 2;
  }
  for (const r of rows) out(`== #${r.train_issue}: ${r.exception_session_pct == null ? 'no session, so no figure' : `${r.exception_session_pct}% of sessions with an exception, ${r.new_error_types} new error type${r.new_error_types === 1 ? '' : 's'}`} (${r.detail})`);
  if (argv.includes('--dry-run')) {
    out(`== reliability: dry run, ${rows.length} row${rows.length === 1 ? '' : 's'} not written`);
    return 0;
  }
  try {
    const written = await appendImpl('train_events', rows, { token: token() });
    out(`== reliability: ${written} reading${written === 1 ? '' : 's'} written`);
    return 0;
  } catch (error) {
    err(`!! reliability: not written (${String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0].slice(0, 300)})`);
    return 1;
  }
}

if (isMain(import.meta.url)) process.exit(await main(process.argv.slice(2)));
