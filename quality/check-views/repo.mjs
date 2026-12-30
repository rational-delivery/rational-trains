// The same rows in two repositories must each read as they read alone: a join that forgot `repo` mixes them.
import { bqIso } from '../../lib/time.mjs';
import { TRANSCRIPT_REPAIR } from '../sessions.mjs';
import { body, FIRST_REPO, Q, rowsOf } from './fixture.mjs';

export const SECOND_REPO = 'fx-owner/second-deployment';

const STAMP = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2})?Z?$/;

// The shift keeps every interval, so the copy reads alone as the original does.
/** @param {Record<string, any>} c @param {{ keep?: string[], shiftMs?: number }} [o] */
export function secondOf(c, { keep = [], shiftMs = 0 } = {}) {
  const later = (/** @type {unknown} */ v) => (shiftMs && typeof v === 'string' && STAMP.test(v) ? new Date(Date.parse(v.includes('T') ? v : `${v.replace(' ', 'T')}Z`) + shiftMs).toISOString().replace('.000Z', 'Z') : v);
  return Object.fromEntries(Object.entries(c).map(([k, v]) => [k, Array.isArray(v) && !keep.includes(k) ? v.map((r) => ({ ...Object.fromEntries(Object.entries(r).map(([f, x]) => [f, later(x)])), repo: SECOND_REPO })) : v]));
}

/** @param {Record<string, any>} c @param {{ keep?: string[], shiftMs?: number }} [o] */
export function doubled(c, o = {}) {
  const second = secondOf(c, o);
  return Object.fromEntries(Object.entries(c).map(([k, v]) => [k, Array.isArray(v) && Array.isArray(second[k]) && second[k] !== v ? [...v, ...second[k]] : v]));
}

// The second's G1 sits at the first's S1: a pairing by place that forgot `repo` makes S1 no longer unique.
export function crossReviewCases() {
  const at = '2026-10-24T12:00:00Z';
  const run = (/** @type {string} */ reviewer) => ({ pr: 9701, head: 'h1', reviewer, recorded_at: at, source: 'car-report', round: 1, model: reviewer === 'sonnet' ? 'claude-sonnet-5-5' : 'gemini-3.1-pro-preview', kept: 1, verified_real: 1, verified_false: 0 });
  const kept = (/** @type {string} */ reviewer, /** @type {string} */ id, /** @type {string} */ place, /** @type {string} */ severity) => ({ pr: 9701, head: 'h1', finding_id: id, recorded_at: at, reviewer, kind: 'kept', severity, verdict: 'real', overlap_ids: [], place });
  const landed = (/** @type {string} */ reviewer) => ({ pr: 9701, reviewer, head: 'h1', stage: 'review_landed', ts: at });
  const discounts = [{ name: 'fx-none', reviewer: 'gemini', model: 'gemini-4-argon', factor: '0.5', valid_from: '2026-10-01', valid_until: '2026-10-31' }];
  const first = { runs: [run('sonnet'), run('gemini')], findings: [kept('sonnet', 'S1', 'src/a.js:10', 'P1'), kept('gemini', 'G1', 'src/b.js:50', 'P2')], cars: [{ pr: 9701, train_issue: 9071, opened_at: at }], events: [landed('sonnet'), landed('gemini')], discounts };
  const second = secondOf({ runs: [run('gemini')], findings: [kept('gemini', 'G1', 'src/a.js:12', 'P2')], cars: [{ pr: 9701, train_issue: 9072, opened_at: at }], events: [landed('gemini')], discounts }, { keep: ['discounts'] });
  const together = Object.fromEntries(Object.keys(first).map((k) => [k, k === 'discounts' ? discounts : [...first[k], ...second[k]]]));
  return { first, second, together };
}

/** @param {Record<string, any>[]} rows @param {string} repo */
export const ofRepo = (rows, repo) => rows.filter((r) => String(r.repo) === repo).map(({ repo: _, ...rest }) => rest);

export const CAR_ROW_TYPES = { pr: 'INT64', recorded_at: 'TIMESTAMP', source: 'STRING', title: 'STRING', merged_at: 'TIMESTAMP', developer_effort: 'STRING', developer_model: 'STRING', developer_effort_turns: 'STRING', state: 'STRING', merge_commit: 'STRING', set_developer_effort: 'STRING', set_max_code_lines: 'INT64', set_reviewers: 'STRING', set_developer_executor: 'STRING', set_size_lines: 'INT64', set_size_captured: 'BOOL', repo: 'STRING' };

// The first deployment's raw rows carry repo NULL, as its writers send them.
export const LATEST_REPO_CASE = {
  rows: [
    { pr: 9601, recorded_at: '2026-10-25 10:00:00', title: 'first, older', repo: null },
    { pr: 9601, recorded_at: '2026-10-25 11:00:00', title: 'first, newest', repo: null },
    { pr: 9601, recorded_at: '2026-10-25 12:00:00', title: 'second', repo: SECOND_REPO },
  ],
  /** [repo, title] */
  want: [
    [FIRST_REPO, 'first, newest'],
    [SECOND_REPO, 'second'],
  ],
};

/** @param {string} view */
export const latestRepoSql = (view, c = LATEST_REPO_CASE) =>
  [`WITH fx_cars_raw AS (${rowsOf(c.rows, CAR_ROW_TYPES)})`, `SELECT repo, pr, title FROM (${body(view).replaceAll(`\`${Q}.cars\``, 'fx_cars_raw')}) ORDER BY repo, pr`].join('\n');

// #801: the newest open row's cap wins; a row written after the merge never replaces it, its 500 or its NULL.
export const LATEST_CAP_CASE = {
  rows: [
    { pr: 9611, recorded_at: '2026-11-09 10:00:00', title: 'open, 250', set_max_code_lines: 250 },
    { pr: 9611, recorded_at: '2026-11-09 11:00:00', title: 'merged, 500', merged_at: '2026-11-09 10:30:00', set_max_code_lines: 500 },
    { pr: 9611, recorded_at: '2026-11-09 12:00:00', title: 'merged, none', merged_at: '2026-11-09 10:30:00' },
    { pr: 9612, recorded_at: '2026-11-09 10:00:00', title: 'open, 250', set_max_code_lines: 250 },
    { pr: 9612, recorded_at: '2026-11-09 11:00:00', title: 'open, 500', set_max_code_lines: 500 },
    { pr: 9613, recorded_at: '2026-11-09 10:00:00', title: 'merged, none', merged_at: '2026-11-09 09:00:00' },
  ],
  /** [pr, set_max_code_lines] */
  want: [
    [9611, 250],
    [9612, 500],
    [9613, null],
  ],
};

/** @param {string} view */
const latestCapSql = (view, c = LATEST_CAP_CASE) =>
  [`WITH fx_cars_raw AS (${rowsOf(c.rows, CAR_ROW_TYPES)})`, `SELECT pr, set_max_code_lines FROM (${body(view).replaceAll(`\`${Q}.cars\``, 'fx_cars_raw')}) ORDER BY pr`].join('\n');

/** @param {{ sql: Record<string, string>, query: (sql: string, o: { token: string }) => Promise<Record<string, any>[]>, token: string, say: (ok: boolean, line: string) => void }} o */
export async function checkLatestCap({ sql, query, token, say }) {
  const what = "cars_latest on fixtures, the car's cap (#801)";
  try {
    const got = (await query(latestCapSql(sql.cars_latest), { token })).map((r) => [Number(r.pr), r.set_max_code_lines == null ? null : Number(r.set_max_code_lines)]);
    const ok = JSON.stringify(got) === JSON.stringify(LATEST_CAP_CASE.want);
    say(ok, `${what}: ${ok ? "the newest open row's, never a row written after the merge, its 500 or its NULL" : `got ${JSON.stringify(got)}, want ${JSON.stringify(LATEST_CAP_CASE.want)}`}`);
  } catch (error) {
    say(false, `${what}: ${/** @type {Error} */ (error).message}`);
  }
}

const MERGED = '2026-12-28 10:30:00';
// #2863: a transcript's repair after the merge is served; an ordinary sync after it is not, before the repair or behind it.
export const LATEST_REPAIR_CASE = {
  rows: [
    { pr: 9621, recorded_at: '2026-12-28 10:00:00', source: 'sync', title: 'open, unread' },
    { pr: 9621, recorded_at: '2026-12-28 11:00:00', source: TRANSCRIPT_REPAIR, title: 'repaired', merged_at: MERGED, developer_effort: 'xhigh', developer_model: 'model-a', developer_effort_turns: 'xhigh 9' },
    { pr: 9621, recorded_at: '2026-12-28 12:00:00', source: 'sync', title: 'synced again', merged_at: MERGED, developer_effort: 'low', developer_model: 'model-b', developer_effort_turns: 'low 2' },
    { pr: 9623, recorded_at: '2026-12-28 10:00:00', source: 'sync', title: 'open, unread', state: 'OPEN', set_developer_effort: 'high' },
    { pr: 9623, recorded_at: '2026-12-28 11:00:00', source: TRANSCRIPT_REPAIR, title: 'repaired, never synced after the merge', state: 'MERGED', merge_commit: 'c1', merged_at: MERGED, developer_effort: 'high', developer_model: 'model-a', developer_effort_turns: 'high 3' },
    { pr: 9622, recorded_at: '2026-12-28 10:00:00', source: 'sync', title: 'open, unread' },
    { pr: 9622, recorded_at: '2026-12-28 11:00:00', source: 'sync', title: 'merged, synced', merged_at: MERGED, developer_effort: 'low', developer_model: 'model-b', developer_effort_turns: 'low 2' },
  ],
  /** [pr, developer_effort, developer_model, developer_effort_turns, merged_at, state, merge_commit, set_developer_effort] */
  want: [
    [9621, 'xhigh', 'model-a', 'xhigh 9', '2026-12-28T10:30:00Z', null, null, null],
    [9622, null, null, null, '2026-12-28T10:30:00Z', null, null, null],
    [9623, 'high', 'model-a', 'high 3', '2026-12-28T10:30:00Z', 'MERGED', 'c1', 'high'],
  ],
};

/** @param {Record<string, any>[]} rows */
export const repairRows = (rows) => rows.map((r) => [Number(r.pr), r.developer_effort ?? null, r.developer_model ?? null, r.developer_effort_turns ?? null, String(bqIso(r.merged_at)).replace('.000Z', 'Z'), r.state ?? null, r.merge_commit ?? null, r.set_developer_effort ?? null]);

/** @param {string} view */
const latestRepairSql = (view, c = LATEST_REPAIR_CASE) =>
  [`WITH fx_cars_raw AS (${rowsOf(c.rows, CAR_ROW_TYPES)})`, `SELECT pr, developer_effort, developer_model, developer_effort_turns, merged_at, state, merge_commit, set_developer_effort FROM (${body(view).replaceAll(`\`${Q}.cars\``, 'fx_cars_raw')}) ORDER BY pr`].join('\n');

/** @param {{ sql: Record<string, string>, query: (sql: string, o: { token: string }) => Promise<Record<string, any>[]>, token: string, say: (ok: boolean, line: string) => void }} o */
export async function checkLatestRepair({ sql, query, token, say }) {
  const what = "cars_latest on fixtures, a merged car's repaired model and effort (#2863)";
  try {
    const got = repairRows(await query(latestRepairSql(sql.cars_latest), { token }));
    const ok = JSON.stringify(got) === JSON.stringify(LATEST_REPAIR_CASE.want);
    say(ok, `${what}: ${ok ? "the transcript's, never an ordinary sync's after the merge" : `got ${JSON.stringify(got)}, want ${JSON.stringify(LATEST_REPAIR_CASE.want)}`}`);
  } catch (error) {
    say(false, `${what}: ${/** @type {Error} */ (error).message}`);
  }
}

/** @param {string} first */
export const latestRepoWant = (first, c = LATEST_REPO_CASE) =>
  c.want
    .map(([repo, title]) => [repo === FIRST_REPO ? first : repo, title])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
