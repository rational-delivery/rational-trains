// @ts-check
// Who a car asked to review its round 1: its issue's **Reviewers:** line, else RT_CAR_REVIEWERS. A column and a
// "not started" count follow that request, never a saved notStarted alone (#2096).
import { scrubPosted } from './scrub.mjs';
import { carReviewersOf } from '../../train/settings.mjs';
import { CAR_DEFAULT, CAR_DEFAULT_ERROR, CAR_DEFAULT_LEVEL, CAR_DEFAULT_OFF, DUE_IN_ROUND_ONE, NAMES, REPORT_ORDER } from '../../lib/reviewers.mjs';

/** @typedef {{ keys: readonly string[], level: string | null, error?: string | null, due?: readonly string[], off?: readonly string[], from?: number | null }} CarList */

/** @type {Readonly<CarList>} */
export const DEPLOYMENT_LIST = Object.freeze({ keys: CAR_DEFAULT, level: CAR_DEFAULT_LEVEL, error: CAR_DEFAULT_ERROR, due: DUE_IN_ROUND_ONE, off: CAR_DEFAULT_OFF, from: null });

/** @param {readonly string[]} keys */
const names = (keys) => keys.map((key) => NAMES[key]).join(', ');

/** @param {CarList} list */
export function roundOneLine({ keys, level, error = null, off = [], from = null }) {
  if (error) return `**Round 1's reviewers:** \`RT_CAR_REVIEWERS\` could not be read (${scrubPosted(error)}): ${names(keys)} alone until it is fixed.`;
  if (from != null) return `**Round 1's reviewers:** ${names(keys)}, from #${from}'s own **Reviewers:** line, which wins over \`RT_CAR_REVIEWERS\`.`;
  return `**Round 1's reviewers:** ${names(keys)}, from \`RT_CAR_REVIEWERS\` (${level} level); a car's own **Reviewers:** line wins over it.${off.length ? ` ${off.map((key) => `${NAMES[key]}: off, no Google Cloud`).join('; ')}.` : ''}`;
}

/**
 * The car's own line over the deployment's list; an issue that cannot be read is said, and takes the deployment's.
 * @param {number | null | undefined} issue
 * @param {{ gh?: import('../../lib/code-host/hosts.mjs').Runner, deployment?: Readonly<CarList>, err?: (s: string) => void }} [o]
 * @returns {Readonly<CarList>}
 */
export function carList(issue, { gh, deployment = DEPLOYMENT_LIST, err = (s) => void process.stderr.write(s) } = {}) {
  if (!issue) return deployment;
  try {
    const own = carReviewersOf(issue, gh ? { gh } : {});
    if (own == null) return deployment;
    const keys = Object.freeze([...own]);
    const due = Object.freeze(REPORT_ORDER.filter((r) => keys.includes(r.key) && !r.gatesCar).map((r) => r.key));
    return Object.freeze({ keys, level: null, error: null, due, off: Object.freeze([]), from: issue });
  } catch (error) {
    err(`== #${issue}'s **Reviewers:** line not read (${String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0].slice(0, 200)}): RT_CAR_REVIEWERS's list stands for it\n`);
    return deployment;
  }
}

/** What a car's report saves of its list, apart from its columns and its notStarted. @param {CarList | null | undefined} list */
export const requestOf = (list) => (list ? { requested: [...list.keys] } : {});

/** A report posted before #2096 saved no request: the deployment's list stands for it. @param {{ requested?: unknown }} car @returns {readonly string[]} */
export const requestedBy = (car) => (Array.isArray(car?.requested) ? car.requested : CAR_DEFAULT);

/**
 * The train's cars, each with its request; one saved before #2096 has its issue's line read again.
 * @param {any[]} cars @param {(car: any) => number | null} issueOf @param {Parameters<typeof carList>[1]} [o]
 */
export const withRequested = (cars, issueOf, o) => cars.map((car) => (Array.isArray(car.requested) ? car : { ...car, requested: [...carList(issueOf(car), o).keys] }));
