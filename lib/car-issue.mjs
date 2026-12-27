// @ts-check
// The car's own issue beside pr on the car-scoped rows (#1582): pr stays their key until the contract (#923).
import { compareReleases, isRelease } from './release.mjs';

/** #1995 */
export const CAR_ISSUE_TABLES = Object.freeze(['car_events', 'car_proofs', 'finding_status', 'findings', 'gemini_runs', 'review_rounds', 'review_runs', 'test_runs']);
export const CAR_ISSUE = 'car_issue';

/**
 * #928: a producer writes car_issue from the first release whose station reads it; a train branch keeps main's VERSION
 * until its release, and a station refuses a column it lacks in a file of its own version.
 */
export const CAR_ISSUE_SINCE = '0.8.0';

/** A car branch as a lane cuts it (instructions/trains.md). */
const CAR_BRANCH = /^(?:feat|fix)\/([1-9]\d{0,9})-[\w.-]+$/;

export const issueOfBranch = (/** @type {unknown} */ branch) => Number(String(branch ?? '').match(/(?:^|\/)(\d+)-/)?.[1]) || null;

/** A "(#N)" earlier in the title is a reference, not the car. */
export const issueOfTitle = (/** @type {unknown} */ title) => Number(String(title ?? '').match(/\(#(\d+)\)\s*$/)?.[1]) || null;

/** The queue's car alone also reads a leading `#N` (#752); the journal's `issueOfTitle` stays as it is. @param {{ branch: string, title: string, local?: string | null }} pr */
export const issueOfPr = ({ branch, title, local = null }) => issueOfBranch(branch) ?? issueOfTitle(title) ?? (Number(title.match(/^#(\d+)\b/)?.[1]) || null) ?? issueOfBranch(local);

/** @param {unknown} version a producer's rt_version */
export function writesCarIssue(version) {
  return isRelease(version) && compareReleases(version, CAR_ISSUE_SINCE) >= 0;
}

/** An explicit car, else a car branch's; null for anything else, never a guess. @param {{ car?: unknown, branch?: unknown }} o @returns {number | null} */
export function carIssueOf({ car = null, branch = null }) {
  if (typeof car === 'number' && Number.isSafeInteger(car) && car > 0) return car;
  const named = typeof branch === 'string' ? CAR_BRANCH.exec(branch) : null;
  return named ? Number(named[1]) : null;
}

/** #2000: a direct producer's column, of the car it knows; none (NULL) where it knows none. @param {unknown} car @returns {{ car_issue?: number }} */
export function carColumn(car) {
  const issue = carIssueOf({ car });
  return issue == null ? {} : { [CAR_ISSUE]: issue };
}

/**
 * A row that names no car_issue of its own takes `car`, else its own branch's; one of no car, or of another table, is kept.
 * @template {Record<string, unknown>} R @param {string} table @param {R[]} rows @param {unknown} [car] @returns {R[]}
 */
export function withCarIssue(table, rows, car = null) {
  if (!CAR_ISSUE_TABLES.includes(table)) return rows;
  return rows.map((row) => {
    const issue = row == null || Object.hasOwn(row, CAR_ISSUE) ? null : carIssueOf({ car, branch: row.branch });
    return issue == null ? row : { ...row, [CAR_ISSUE]: issue };
  });
}

/** @template {Record<string, unknown> | null | undefined} R @param {R} row @returns {R} */
export function withoutCarIssue(row) {
  if (row == null || !Object.hasOwn(row, CAR_ISSUE)) return row;
  const { [CAR_ISSUE]: _car, ...rest } = row;
  return /** @type {R} */ (rest);
}
