import { count, isObject } from './context.mjs';

/** No line in it: a function that only moved is the same one (#1430). */
export const functionKey = (/** @type {{ namespace: string, name: string }} */ f) => `${f.namespace}/${f.name}`;

const isFunctionList = (/** @type {any} */ fns) => isObject(fns) && typeof fns.run === 'string' && fns.run && (fns.commit === null || typeof fns.commit === 'string') && Array.isArray(fns.list) && fns.list.every((/** @type {unknown} */ k) => typeof k === 'string');

/** @param {any} fns @returns {{ run: string, commit: string | null, uncovered?: number, list: string[] } | null} */
export function functionList(fns) {
  if (fns === undefined) return null;
  if (!isFunctionList(fns)) throw new Error('"functions" is not { run, commit, list } (the coverage run its list of functions over the bar came from)');
  if (fns.uncovered !== undefined && !count(fns.uncovered)) throw new Error(`"functions" has "uncovered" ${JSON.stringify(fns.uncovered)}: the measured files its coverage run left uncovered are a whole number, 0 or more`);
  return fns;
}

/** @param {any} from @returns {{ functions?: any[] }} */
export const withFunctions = (from) => (Array.isArray(from?.functions) ? { functions: from.functions } : {});

/** How much of the code its coverage build covered (#2342). @param {any} from @returns {{ metrics?: { files: number, files_uncovered: number } }} */
export const withCompleteness = ({ metrics }) => (count(metrics?.files_uncovered) ? { metrics: { files: metrics.files, files_uncovered: metrics.files_uncovered } } : {});

/** Within this many more uncovered files than the baseline's build, or this share of the measured ones, a build is complete. */
const [MORE_FILES, MORE_SHARE] = [5, 0.02];
/** Whether a build lost coverage the baseline's own had; false where either count is missing (#2342). @param {any} metrics @param {{ uncovered?: number } | null} [base] */
export const isIncomplete = (metrics, base) => count(base?.uncovered) && count(metrics?.files_uncovered) && metrics.files_uncovered - Number(base?.uncovered) > Math.max(MORE_FILES, MORE_SHARE * metrics.files);

/**
 * Never from a run whose count was refused: a new function would enter the list it is named against.
 * @param {any} tool @param {{ run?: string | null, refused: any[], commitOf: (run: string) => { commit: string } | null }} o
 */
export function listFrom(tool, { run, refused, commitOf }) {
  const scored = withFunctions(tool).functions;
  if (!scored || !run || refused.length) return {};
  const uncovered = withCompleteness(tool).metrics?.files_uncovered;
  return { functions: { run, commit: commitOf(run)?.commit ?? null, ...(uncovered === undefined ? {} : { uncovered }), list: scored.map(functionKey).sort() } };
}
