// The code host's tool under a caller's own time limit: the wrapper's rate-limit back-off would outlast it.
import { hostFor, portsOf, productRepo } from '../lib/code-host/hosts.mjs';
import { HOSTS } from '../lib/code-host/remotes.mjs';
import { loadSettings } from '../lib/settings.mjs';

/** @typedef {import('../lib/code-host/hosts.mjs').Runner} Runner */

export const TICK_WAITS = Object.freeze([15_000]);

/** The host this deployment's settings name, with no repository asked for. */
export const hostHere = () => hostFor({ settings: () => loadSettings() });

/** That host's own runner, looked up at the call. @type {Runner} */
export const hostRunner = (args, input, opts) => hostHere().runner(args, input, opts);

/** `[]` when no wait fits. @param {number} left @returns {number[]} */
function waitsWithin(left) {
  const waits = [];
  for (let wait = 30_000, sum = 0; sum + wait <= left; sum += wait, wait *= 2) waits.push(wait);
  return waits;
}

/** @param {number} budgetMs @param {{ now?: () => number, gh?: Runner }} [options] @returns {Runner} */
export function ghWithin(budgetMs, { now = Date.now, gh = hostRunner } = {}) {
  const deadline = now() + budgetMs;
  return (args, input, opts = {}) => gh(args, input, { waits: waitsWithin(deadline - now()), ...opts });
}

/** The product's tracker with its lists read over REST whatever the deployment's transport, so a tick's bodies stay off GraphQL's hourly points (#2216). @param {Runner} [gh] */
export const restTracker = (gh = hostRunner) => portsOf(productRepo(), { gh, env: { ...process.env, RT_CODE_HOST_TRANSPORT: 'rest' } }).tracker;

/** @param {string} cmd */
const isHostTool = (cmd) => Object.values(HOSTS).some((h) => h.needs.tools.includes(cmd));

/**
 * Invariant: a call the queue never repeats (retrySafe false: a merge, a comment, an edit) gets `waits: []`, so the runner
 * never waits on it: only one GitHub refused is made over REST, at once (#2289); a merge slept on and remade would land
 * past the one tested-target check.
 * @param {typeof import('node:child_process').execFileSync} exec @param {(ms: number) => void} sleep
 */
export const queueExec = (exec, sleep) => (cmd, args, opts) => {
  if (!isHostTool(cmd)) return exec(cmd, args, opts);
  try {
    return hostRunner(args, opts.input, { timeout: opts.timeout, killSignal: opts.killSignal, waits: opts.waits, twinOf: opts.twinOf, trim: opts.trim, env: opts.env, run: exec, sleep });
  } catch (error) {
    if (error.limited) error.final = true;
    throw error;
  }
};

export const sleepSync = (/** @type {number} */ ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
