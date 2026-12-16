// @ts-check
// An in-memory test executor for tests (#2221), held to the port's contract as the real adapters are.
import { attempt } from './port.mjs';

/** @typedef {import('./port.mjs').Executor} Executor */
/** @typedef {import('./port.mjs').RunSpec} RunSpec */

/**
 * `fail` makes a run throw before it acts, as an adapter that could not start it.
 * @param {{ name?: Executor, status?: number, reports?: string, fail?: string | null }} [world]
 */
export function fakeExecutor({ name = 'local', status = 0, reports = 'folder:/fake/reports', fail = null } = {}) {
  /** @type {RunSpec[]} */
  const calls = [];
  return Object.freeze({
    name,
    calls,
    /** @param {RunSpec} spec */
    run: (spec) =>
      attempt(spec, async () => {
        calls.push(structuredClone(spec));
        if (fail) throw new Error(fail);
        return { status, log: null, reports, seconds: { run: 0, provision: 0 } };
      }),
  });
}
