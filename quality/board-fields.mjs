// @ts-check
// The board's fields, one list (#1112): the metric writer, the deployment check, the board's setup and the status MCP's board tool read it.
import { STATUS_ORDER } from '../lib/board-names.mjs';
import { bqIso } from '../lib/time.mjs';

/**
 * @typedef {'text' | 'number' | 'date' | 'select'} Kind
 * @typedef {'car' | 'train'} Scope a car's own value, or its train's (the Train option, the train item's state)
 * @typedef {{ name: string, type: Kind, scope: Scope, writer: 'statuses' | 'signal' | 'roster' | 'metrics', unknown: string }} BoardField
 */

export const STATUS_STAGES = Object.freeze({ 'In Progress': 'status_in_progress', 'Ready for Deployment': 'status_ready', Done: 'status_done' });
/** @type {readonly string[]} */
export const STATUS_MOVES = Object.freeze(Object.values(STATUS_STAGES));
/** @type {Record<string, string>} */
export const STATUS_OF = Object.fromEntries(Object.entries(STATUS_STAGES).map(([status, stage]) => [stage, status]));

/** @param {string} name @param {Kind} type @param {BoardField['writer']} writer @param {string} unknown @param {Scope} [scope] @returns {BoardField} */
const field = (name, type, writer, unknown, scope = 'car') => Object.freeze({ name, type, scope, writer, unknown });

export const BOARD_FIELDS = Object.freeze([
  field('Status', 'select', 'statuses', 'its moves were not read'),
  field('Train state', 'select', 'signal', "the train item's, not a car's", 'train'),
  // A single-select: groups follow the options' order, newest first; Parent issue sorts by title and cannot reverse.
  field('Train', 'select', 'metrics', "the train's label", 'train'),
  field('Car #', 'number', 'roster', 'never unknown: the issue number'),
  // Stamped on the board only, by the train's release (prod-verify's stampTrainCars): an unknown never clears it.
  field('Version', 'text', 'metrics', 'no version on its PR rows: the release stamps it on the board'),
  field('PR to live (min)', 'number', 'metrics', 'not live yet, or its opening or live moment is not recorded'),
  field('Rounds', 'number', 'metrics', 'no review round recorded'),
  field('Test runs', 'number', 'metrics', 'never unknown with a PR'),
  // The share of RUNS that passed: one flaky run among two reads 50%.
  field('Passed (%)', 'number', 'metrics', 'no test run recorded'),
  field('Tests passed (%)', 'number', 'metrics', 'no run recorded its test counts'),
  field('Flaky runs', 'number', 'metrics', 'no test run recorded'),
  field('Dev Time (min)', 'number', 'metrics', 'its GO, or its Ready or merge after it, is not recorded'),
  field('Release Time (min)', 'number', 'metrics', 'its Ready or merge, or its Done or live after it, is not recorded'),
  field('Findings real', 'number', 'metrics', 'no review round recorded, or one with no verdict count'),
  field('Findings false', 'number', 'metrics', 'no review round recorded, or one with no verdict count'),
  field('Cost (USD)', 'number', 'metrics', 'a review or test run has no cost recorded'),
  // Real money only: platform-key reviews; the subscription and the credits are not paid per car.
  field('To Pay (USD)', 'number', 'metrics', 'a paid review has no cost recorded'),
  // Car-issue totals over its PRs.
  field('API price (USD)', 'number', 'metrics', 'a PR has no cost row yet, or a part of its price is unknown'),
  field('Human equivalent (h)', 'number', 'metrics', 'a PR has no cost row yet, or its lines were not measured'),
  field('Live', 'date', 'metrics', 'not live yet'),
]);

/** @param {(f: BoardField) => boolean} pick @returns {Record<string, Kind>} */
export const fieldTypes = (pick) => Object.fromEntries(BOARD_FIELDS.filter(pick).map((f) => [f.name, f.type]));

/**
 * Per issue its newest Status move, the rank breaking a tie; no move is a null Status (Todo), never an unread one.
 * @param {Record<string, unknown>[]} rows car_events rows: detail `#<issue>`, a status stage, ts @param {number[]} issues
 * @returns {Map<number, { status: string | null, updatedAt: string | null }>}
 */
export function statusesOf(rows, issues) {
  /** @type {Map<number, { status: string | null, updatedAt: string | null }>} */
  const out = new Map(issues.map((n) => [n, { status: null, updatedAt: null }]));
  const rank = (/** @type {string | null} */ status) => (status == null ? 0 : STATUS_ORDER.indexOf(status));
  for (const row of rows) {
    const n = Number(String(row.detail ?? '').replace(/^#/, ''));
    const status = STATUS_OF[String(row.stage)];
    const at = bqIso(row.ts);
    const seen = out.get(n);
    if (!seen || !status || !at) continue;
    if (seen.updatedAt == null || at > seen.updatedAt || (at === seen.updatedAt && rank(status) > rank(seen.status))) out.set(n, { status, updatedAt: at });
  }
  return out;
}
