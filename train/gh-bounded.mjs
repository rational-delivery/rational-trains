// gh under a caller's own time limit: the wrapper's rate-limit back-off would outlast it.
import { ghRun, ghText, limited } from '../quality/gh.mjs';

export const TICK_WAITS = Object.freeze([15_000]);

/** `[]` when no wait fits. @param {number} left @returns {number[]} */
function waitsWithin(left) {
  const waits = [];
  for (let wait = 30_000, sum = 0; sum + wait <= left; sum += wait, wait *= 2) waits.push(wait);
  return waits;
}

/** @param {number} budgetMs @param {{ now?: () => number, gh?: typeof ghText }} [options] @returns {typeof ghText} */
export function ghWithin(budgetMs, { now = Date.now, gh = ghText } = {}) {
  const deadline = now() + budgetMs;
  return (args, input, opts = {}) => gh(args, input, { waits: waitsWithin(deadline - now()), ...opts });
}

/**
 * Invariant: a call the queue never repeats (retrySafe false: a merge, a comment, an edit) gets `waits: []`, so ghRun
 * never waits on it: only one GitHub refused is made over REST, at once (#2289); a merge slept on and remade would land
 * past the one tested-target check.
 * @param {typeof import('node:child_process').execFileSync} exec @param {(ms: number) => void} sleep
 */
export const queueExec = (exec, sleep) => (cmd, args, opts) => {
  if (cmd !== 'gh') return exec(cmd, args, opts);
  try {
    return ghRun(args, { timeout: opts.timeout, killSignal: opts.killSignal, waits: opts.waits, run: exec, sleep });
  } catch (error) {
    if (limited(error)) error.final = true;
    throw error;
  }
};

export { sleepSync } from '../quality/gh.mjs';
