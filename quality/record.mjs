// record() never throws: a failed write warns on stderr and never blocks a review, a report or a merge. RT_QUALITY_OFF=1 skips writing.
import { readSwitch } from '../lib/env-names.mjs';
import { contextKey, provenanceOf } from '../lib/provenance.mjs';
import { settingsProblems } from '../lib/result-file.mjs';
import { SNAPSHOT_TABLE, snapshotRows } from '../lib/settings-digest.mjs';
import { append, gcloudToken, ID_OF } from './journal.mjs';

// The insertId is the row's key and its write moment: a retry within BigQuery's dedupe window keeps one copy; a rewrite of the key is a new row.
export { ID_OF };

const say = (line) => process.stderr.write(`== quality data: ${line}\n`);
const TIMEOUT_MS = 20_000;

export const QUALITY_OFF = 'RT_QUALITY_OFF';
export const qualityOff = (env = process.env) => readSwitch('QUALITY_OFF', env) === '1';

/**
 * `version` and `provenance` are the rows' producer's, null (each field) when unknown; left out, the writing process's.
 * @param {Record<string, import('./journal.mjs').Row[]>} tables
 * @param {{ token?: string, fetchImpl?: typeof fetch, warn?: (line: string) => void, env?: NodeJS.ProcessEnv, version?: string | null, provenance?: import('../lib/provenance.mjs').Provenance | null }} [opts]
 */
export async function record(tables, { token, fetchImpl = fetch, warn = say, env = process.env, version, provenance } = {}) {
  if (qualityOff(env)) return { ok: true, skipped: true, written: {} };
  const written = {};
  try {
    const pending = Object.entries(tables ?? {}).map(([table, rows]) => [table, (rows ?? []).filter(Boolean)]).filter(([, rows]) => rows.length);
    if (!pending.length) return { ok: true, written };
    for (const [table] of pending) if (!ID_OF[table]) throw new Error(`no such table here: ${table}`);
    const auth = token ?? gcloudToken();
    // A slow API must not hold up the script it rides on.
    const timed = (url, init) => fetchImpl(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    for (const [table, rows] of pending) written[table] = await append(table, rows, { token: auth, fetchImpl: timed, version, provenance });
    return { ok: true, written };
  } catch (error) {
    const message = String(error?.message ?? error).slice(0, 300);
    warn(`not written (${message}); nothing else is affected`);
    return { ok: false, error: message, written };
  }
}

/** @type {Readonly<Record<string, readonly string[]>>} the columns a table may lack until `setup.sh --tables` adds them */
export const LATE_COLUMNS = Object.freeze({
  cars: Object.freeze(['set_feature_flag', 'set_max_code_lines', 'set_size_lines', 'set_size_captured', 'set_bug_fix', 'set_locked_test', 'set_developer_executor']),
  review_runs: Object.freeze(['plan_limit_hit', 'fallback', 'plan_cost_usd', 'methodology_version']),
  findings: Object.freeze(['methodology_version', 'finding_key']),
  car_costs: Object.freeze(['session_input_tokens', 'session_cache_write_tokens', 'session_cache_read_tokens', 'session_output_tokens', 'test_author_cost_usd']),
  locked_tests: Object.freeze(['none_cause']),
});

const without = (columns, row) => (row ? Object.fromEntries(Object.entries(row).filter(([c]) => !columns.includes(c))) : row);

/** The column a "no such field" refusal names, in SQLite's words or BigQuery's (its message, else its location); null where it names none. @param {unknown} message */
export function refusedField(message) {
  const text = String(message ?? '');
  return /no such field: ?([A-Za-z_]\w*)/i.exec(text)?.[1] ?? /"location":"([A-Za-z_]\w*)"[^}]*no such field/i.exec(text)?.[1] ?? null;
}

/**
 * Of the late columns the rows carry, the one the refusal names; every one only where it names none (#866).
 * @param {unknown} message @param {readonly string[]} columns @param {readonly (Record<string, unknown> | null | undefined)[]} rows
 */
export function lateRefused(message, columns, rows) {
  const named = refusedField(message);
  return columns.filter((c) => (named == null || c === named) && rows.some((row) => row && Object.hasOwn(row, c)));
}

// record() stops at the first refused table: the tables before it stay written, it goes again without the late column
// the refusal names, as often as each new refusal names another, then the ones after it. Never throws.
// `provenance`, the rows' producer's, rides on every retry; left out, the writing process's.
/**
 * @param {Record<string, import('./journal.mjs').Row[]>} tables
 * @param {{ what?: string, recordImpl?: Function, late?: Readonly<Record<string, readonly string[]>>, warn?: (line: string) => void, provenance?: import('../lib/provenance.mjs').Provenance }} [o]
 */
export async function recordLate(tables, { what = 'the rows', recordImpl = record, late = LATE_COLUMNS, warn = say, provenance } = {}) {
  const quiet = { warn: () => {}, ...(provenance === undefined ? {} : { provenance }) };
  /** @type {Record<string, string[]>} */
  const held = {};
  let unnamed = false;
  const written = {};
  let left = tables;
  let result = await recordImpl(left, quiet);
  while (result?.ok === false && /no such field/i.test(String(result.error ?? ''))) {
    const done = result.written ?? {};
    Object.assign(written, done);
    left = Object.fromEntries(Object.entries(left).filter(([table]) => !(table in done)));
    const table = Object.keys(left).find((t) => (left[t] ?? []).some(Boolean));
    const rows = left[table] ?? [];
    const columns = lateRefused(result.error, late[table] ?? [], rows);
    if (!columns.length) break;
    unnamed ||= refusedField(result.error) == null;
    held[table] = [...(held[table] ?? []), ...columns];
    left = { ...left, [table]: rows.map((row) => without(columns, row)) };
    result = await recordImpl(left, quiet);
  }
  const out = { ...result, written: { ...written, ...result?.written } };
  if (result?.ok === false) warn(`not written (${result.error}); nothing else is affected`);
  else if (Object.keys(held).length) {
    const it = Object.values(held).flat().length > 1 ? 'them' : 'it';
    const blind = unnamed ? ', every late column, as a refusal named none' : '';
    warn(`${Object.entries(held).map(([table, columns]) => `${table} has no ${columns.join(', ')}`).join(' and ')} yet (bash rational-trains/quality/setup.sh --tables adds ${it}): ${what} went without ${it}${blind}`);
  }
  return out;
}

/** @typedef {import('./journal.mjs').Row} Row */
/** @typedef {import('../lib/provenance.mjs').Provenance} Provenance */

/**
 * The rows in one write per producer context, each under its producer's three values with its settings as that
 * digest's snapshot; a row whose producer carried none goes as NULL, never the writer's (#940).
 * @param {Record<string, Row[]>} tables
 * @param {(row: Row, table: string) => Record<string, any> | null | undefined} carrierOf
 * @param {{ recordedAt?: string }} [o]
 * @returns {{ tables: Record<string, Row[]>, provenance: Provenance }[]}
 */
export function byProducer(tables, carrierOf, { recordedAt = new Date().toISOString() } = {}) {
  /** @type {Map<string, { provenance: Provenance, settings: any[] | null, tables: Record<string, Row[]> }>} */
  const groups = new Map();
  for (const [table, rows] of Object.entries(tables ?? {})) {
    for (const row of rows ?? []) {
      if (!row) continue;
      const carrier = carrierOf(row, table);
      const provenance = provenanceOf(carrier);
      const key = contextKey(null, provenance);
      const group = groups.get(key) ?? { provenance, settings: null, tables: {} };
      (group.tables[table] ??= []).push(row);
      const settings = carrier?.settings;
      if (!group.settings && Array.isArray(settings) && settings.length && !settingsProblems(settings).length) group.settings = settings;
      groups.set(key, group);
    }
  }
  return [...groups.values()].map(({ provenance, settings, tables: own }) => ({
    provenance,
    tables: settings && provenance.settings_digest ? { ...own, [SNAPSHOT_TABLE]: snapshotRows(settings, provenance.settings_digest, { recordedAt }) } : own,
  }));
}

/**
 * recordLate over each write in turn, a write with no `provenance` under the writer's own; one result, as recordLate's.
 * @param {{ tables: Record<string, Row[]>, provenance?: Provenance }[]} writes
 * @param {{ what?: string, recordImpl?: Function, late?: Readonly<Record<string, readonly string[]>>, warn?: (line: string) => void }} [options]
 */
export async function recordEach(writes, options = {}) {
  /** @type {{ ok: boolean, written: Record<string, number>, error?: string }} */
  const out = { ok: true, written: {} };
  for (const { tables, provenance } of writes) {
    const result = await recordLate(tables, { ...options, provenance });
    for (const [table, n] of Object.entries(result?.written ?? {})) out.written[table] = (out.written[table] ?? 0) + Number(n);
    if (result?.ok === false && out.ok) Object.assign(out, { ok: false, error: result.error });
  }
  return out;
}
