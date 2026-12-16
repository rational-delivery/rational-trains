// @ts-check
// The test executor port (#2221): where a test run's step runs, one call with a run spec in and a result out. Cloud
// Build (#2222), this machine, its runner image and Kubernetes are adapters behind it; select.mjs chooses one.

/** @typedef {'cloud-build' | 'local' | 'image' | 'kubernetes'} Executor */
/**
 * `image` an immutable reference (a digest), or null: the adapter's own; `source` the packed tree; `resources.machine`
 * null: the adapter's own; `parts` how many parts the run is split into.
 * @typedef {{ run: string, image: string | null, source: string, env: Record<string, string | undefined>, resources: { machine: string | null }, parts: number }} RunSpec
 */
/**
 * `reports` where the run's report folder `<run>/` is: `folder:<absolute dir>`, or a bucket; `log` the run's log, null
 * when it went to the caller's output; `seconds` the billed run and the wait for a machine, null where not known;
 * `notRun` why no test ran (#2230: its wait for room expired), its status NOT_RUN.exit, and `waited` the seconds it waited.
 * @typedef {{ status: number, log: string | null, reports: string, seconds: { run: number | null, provision: number | null }, notRun?: string, waited?: number }} Outcome
 */
/** @typedef {{ ok: true, value: Outcome }} Done */
/** `exit` the caller's exit for it: 64, nothing ran. @typedef {{ ok: false, op: 'run', reason: string, exit: number, cause: unknown }} Refusal */
/** @typedef {Done | Refusal} Result */
/** @typedef {{ name: Executor, run: (spec: RunSpec) => Promise<Result> }} TestExecutor */

export const EXECUTORS = Object.freeze(/** @type {Executor[]} */ (['cloud-build', 'local', 'image', 'kubernetes']));
export const REFUSED = 64;
/** #2230: no verdict of its tests, never a failure; exit 75, EX_TEMPFAIL. */
export const NOT_RUN = Object.freeze({ exit: 75, verdict: 'NOT RUN', why: 'waited too long', words: 'not run (waited too long)' });

/** @param {unknown} error @returns {Refusal} */
export function refused(error) {
  const reason = String(/** @type {{ message?: unknown } | null} */ (error)?.message ?? error);
  return { ok: false, op: 'run', reason, exit: REFUSED, cause: error };
}

/** What makes a spec one no adapter takes, or null. @param {RunSpec} spec @returns {string | null} */
function specProblem(spec) {
  if (!/^[\w.:-]{1,200}$/.test(String(spec?.run ?? ''))) return `the run's name ${JSON.stringify(spec?.run)} is not one word of letters, digits and _ . : -`;
  if (!spec.source) return 'the run spec names no source bundle';
  if (!Number.isInteger(spec.parts) || spec.parts < 1) return `the run spec's parts (${spec.parts}) is not a whole number, 1 or more`;
  if (spec.image != null && !/@sha256:[0-9a-f]{64}$|^sha256:[0-9a-f]{64}$/.test(spec.image)) return `the image ${spec.image} is not an immutable reference: a name and its @sha256 digest, or a sha256 id`;
  return null;
}

/** @param {RunSpec} spec @param {() => Promise<Outcome>} fn @returns {Promise<Result>} */
export async function attempt(spec, fn) {
  const problem = specProblem(spec);
  if (problem) return refused(problem);
  try {
    return { ok: true, value: await fn() };
  } catch (error) {
    return refused(error);
  }
}
